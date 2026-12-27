"""Makes src-tauri/resources/maia3-5m.onnx, the Maia-3 model the app ships, from the official checkpoint.

    python -I scripts/maia/export.py <maia3 repository> <maia3-5m.pt> <out.onnx>

- repository: https://github.com/CSSLab/maia3 at 1e13597c42d4858b7cfd7cfdae01e297263364b2
- checkpoint: https://huggingface.co/UofTCSSLab/Maia3-5M at b6559de2398d7140b985f28fd2c19fb5e47ddabe
- made with Python 3 and the versions in scripts/maia/requirements.txt

Maia-3, code and weights, is AGPL-3.0 (CSSLab, University of Toronto). The
network is unchanged; it is written out in plain operations, and its weights
are stored as 16-bit numbers (widened again when loaded), which halves the file.

Inputs:  tokens float32 [1,64,96], self_elo float32 [1], oppo_elo float32 [1]
Outputs: policy float32 [1,4352] (a score per move), value float32 [1,3]
         (scores for loss, draw, win of the side to move)
"""
import hashlib
import math
import sys

import numpy as np
import onnx
import torch
import torch.nn as nn
import torch.nn.functional as F
from onnx import TensorProto, helper, numpy_helper

CHECKPOINT = "ba14208b2992d85502f5fb501934abf6aaaeb355e9f3fdf90e326911f562524f"
repo, ckpt, out = sys.argv[1:4]
if hashlib.sha256(open(ckpt, "rb").read()).hexdigest() != CHECKPOINT:
    sys.exit("This is not the official maia3-5m.pt")
sys.path.insert(0, repo)
from maia3.uci import load_model, parse_args  # noqa: E402

torch.manual_seed(0)
m = load_model(parse_args(["--model", "maia3-5m", "--checkpoint-path", ckpt, "--device", "cpu", "--no-use-amp"]))


class Attn(nn.Module):
    """nn.MultiheadAttention written out: q,k,v from one matrix, scores + bias, softmax."""
    def __init__(s, a):
        super().__init__(); s.a = a; s.h = a.num_heads; s.d = a.mha.embed_dim // a.num_heads
        E = a.mha.embed_dim
        s.q, s.k, s.v = (nn.Parameter(w.clone()) for w in a.mha.in_proj_weight.split(E))
    def forward(s, x):
        a = s.a
        y = a.sm1(x).reshape(1, -1) if a.sm1 is not None else x.mean(1)
        y = a.ln1(F.gelu(a.sm2(y)))
        y = a.ln2(F.gelu(a.sm3(y))).view(s.h, a.gen_size)
        bias = (y @ a.gab_weight.t()).view(1, s.h, 64, 64)
        q, k, v = ((x @ w.t()).view(1, 64, s.h, s.d).transpose(1, 2) for w in (s.q, s.k, s.v))
        att = torch.softmax(q @ k.transpose(2, 3) / math.sqrt(s.d) + bias, -1)
        return F.linear((att @ v).transpose(1, 2).reshape(1, 64, s.h * s.d), a.mha.out_proj.weight, a.mha.out_proj.bias)

class Rms(nn.Module):
    def __init__(s, n): super().__init__(); s.w = n.weight; s.eps = n.eps if n.eps is not None else torch.finfo(torch.float32).eps
    def forward(s, x): return x / torch.sqrt((x * x).mean(-1, keepdim=True) + s.eps) * s.w

class Export(nn.Module):
    def __init__(s, m):
        super().__init__(); s.m = m
        s.att = nn.ModuleList(Attn(b.self_attn) for b in m.transformer.layers)
        s.n1 = nn.ModuleList(Rms(b.norm1) for b in m.transformer.layers)
        s.n2 = nn.ModuleList(Rms(b.norm2) for b in m.transformer.layers)
    def forward(s, tokens, self_elo, oppo_elo):
        m = s.m; lo, hi = m.elo_embedding_low.weight, m.elo_embedding_high.weight
        def elo(e):
            w = (e / 5000).view(1, 1, 1)
            return (w * lo + (1 - w) * hi).expand(1, 64, -1)
        x = m.token_projection(torch.cat([tokens, elo(self_elo), elo(oppo_elo)], -1))
        for b, att, n1, n2 in zip(m.transformer.layers, s.att, s.n1, s.n2):
            x = n1(x + att(x)); x = n2(x + b.linear2(F.gelu(b.linear1(x))))
        x = m.transformer.norm(x)
        D = m.cfg.head_hid_dim
        to = m.proj_sq_to(x); base = m.proj_sq_from(x) @ to.transpose(1, 2) / math.sqrt(D)   # [1,64,64]
        promo = m.promo_bias_proj(to[:, 56:64]) * math.sqrt(D)                               # [1,8,4] by target file
        promo = base[:, 48:56, 56:64].unsqueeze(-1) + promo.unsqueeze(1)                      # [1,8,8,4]
        policy = torch.cat([base.reshape(1, 4096), promo.reshape(1, 256)], 1)
        v = m.last_ln(x.mean(1))
        return policy, m.fc_value(F.relu(m.fc_value_hid(v)))

e = Export(m).eval()
tok = torch.zeros(1, 64, 96)
tok[0, torch.arange(64), torch.randint(0, 96, (64,))] = 1
example = (tok, torch.tensor([1500.0]), torch.tensor([1100.0]))
with torch.no_grad():
    policy, value = e(*example)
    policy0, value0, _ = m(tok, torch.tensor([1500]), torch.tensor([1100]))
assert (policy - policy0).abs().max() < 1e-3 and (value - value0).abs().max() < 1e-3, "the rewrite differs from the original"
torch.onnx.export(
    e, example, out, dynamo=True, external_data=False, opset_version=18,
    input_names=["tokens", "self_elo", "oppo_elo"], output_names=["policy", "value"],
)

# Store the large weights as 16-bit numbers, cast back to 32 bits when the model is loaded.
g = onnx.load(out)
weights, casts = [], []
for t in g.graph.initializer:
    if t.data_type == TensorProto.FLOAT and np.prod(t.dims) > 64:
        half = numpy_helper.from_array(numpy_helper.to_array(t).astype(np.float16), t.name + "_f16")
        weights.append(half)
        casts.append(helper.make_node("Cast", [half.name], [t.name], to=TensorProto.FLOAT))
    else:
        weights.append(t)
nodes = list(g.graph.node)
del g.graph.initializer[:], g.graph.node[:]
g.graph.initializer.extend(weights)
g.graph.node.extend(casts + nodes)

# PyTorch notes where each operation came from: the folders of this computer. Take the notes out, so the
# file names nobody's computer and comes out the same on any of them.
def forget(message):
    for field, value in message.ListFields():
        if field.name in ("metadata_props", "doc_string"):
            message.ClearField(field.name)
        elif field.message_type is not None:
            for part in value if field.is_repeated else [value]:
                forget(part)


forget(g)
onnx.checker.check_model(g)
onnx.save(g, out)
print(out, hashlib.sha256(open(out, "rb").read()).hexdigest())
