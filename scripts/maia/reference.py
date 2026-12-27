"""Makes src-tauri/tests/fixtures/maia/reference.json: what the ORIGINAL Maia-3 code and weights answer.

    python -I scripts/maia/reference.py <maia3 repository> <maia3-5m.pt> <out.json>

The app's own encoding and model file are tested against these numbers, never
against what they output themselves. Versions: see scripts/maia/export.py.
"""
import json
import sys

import chess
import torch

repo, ckpt, out = sys.argv[1:4]
sys.path.insert(0, repo)
from maia3.dataset import get_legal_moves_mask  # noqa: E402
from maia3.uci import Maia3UCIEngine, parse_args  # noqa: E402
from maia3.utils import mirror_move  # noqa: E402

START = chess.STARTING_FEN
CASES = [
    ("the first move", START, "", 1000),
    ("Black's first move", START, "e2e4", 1000),
    ("Scholar's mate threatened", START, "e2e4 e7e5 d1h5 b8c6 f1c4", 800),
    ("mate in 1", START, "e2e4 e7e5 d1h5 b8c6 f1c4 g8f6", 600),
    ("White may castle short", START, "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5", 1400),
    ("Black may castle short", START, "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d3", 1400),
    ("White may castle long", "r3k2r/pppqppbp/2np1np1/8/3PP3/2N1BN2/PPPQ1PPP/R3K2R w KQkq - 6 8", "", 1800),
    ("Black may castle long", "r3k2r/pppqppbp/2np1np1/8/3PP3/2N1BN2/PPPQ1PPP/R3K2R b KQkq - 6 8", "", 1800),
    ("White takes en passant", START, "e2e4 a7a6 e4e5 d7d5", 2000),
    ("Black takes en passant", START, "a2a3 d7d5 a3a4 d5d4 e2e4", 2000),
    ("White promotes", "8/P6k/8/8/8/8/6K1/1n6 w - - 0 60", "", 1200),
    ("White promotes by taking", "1r5k/P7/8/8/8/8/6K1/8 w - - 0 60", "", 2600),
    ("Black promotes", "1N6/6k1/8/8/8/8/p6K/8 b - - 0 60", "", 1200),
    ("Black promotes by taking", "8/6k1/8/8/8/8/p7/1R5K b - - 0 60", "", 2600),
    ("in check with one reply", START, "e2e4 f7f5 d1h5", 600),
    ("one legal move, not in check", "7k/8/8/8/8/8/4q3/7K w - - 0 1", "", 1600),
    ("more than eight positions", START, "d2d4 d7d5 c2c4 e7e6 b1c3 g8f6 c1g5 f8e7 e2e3 e8g8 g1f3 b8d7 a1c1", 2400),
    ("after both castled", START, "e2e4 c7c5 g1f3 d7d6 f1b5 c8d7 b5d7 d8d7 e1g1 b8c6 f1e1 g8f6 c2c3 e7e6 d2d4 c5d4 c3d4 d6d5 e4e5 f6e4", 2200),
    ("rook ending", "8/5pk1/6p1/1R5p/7P/5KP1/r4P2/8 b - - 3 45", "", 1000),
    ("queen against a lone king", "8/8/8/3k4/8/8/1Q6/K7 w - - 0 1", "", 600),
]

engine = Maia3UCIEngine(parse_args([
    "--model", "maia3-5m", "--checkpoint-path", ckpt, "--device", "cpu", "--no-use-amp", "--use-uci-history",
]))
engine.ensure_model_loaded()
result = []
for name, fen, line, rating in CASES:
    moves = line.split()
    engine.cmd_ucinewgame()
    engine.self_elo = engine.oppo_elo = rating
    engine.cmd_position(f"position fen {fen}" + (f" moves {line}" if moves else ""))
    board = chess.Board(fen)
    fens = [fen]
    for uci in moves:
        move = chess.Move.from_uci(uci)
        assert move in board.legal_moves, f"{name}: {uci} is not legal"
        board.push(move)
        fens.append(board.fen())
    assert engine.board.fen() == board.fen(), name
    tokens = engine._tokens_from_history(engine.history).unsqueeze(0)
    elo = torch.tensor([rating])
    with torch.no_grad():
        policy, value, _ = engine.model(tokens, elo, elo)
    legal = get_legal_moves_mask(board, engine.all_moves_dict)
    p = torch.softmax(policy[0].double().masked_fill(~legal, float("-inf")), -1)
    loss, draw, win = torch.softmax(value[0].double(), -1).tolist()
    own = lambda m: m.uci() if board.turn == chess.WHITE else mirror_move(m.uci())  # noqa: E731
    chances = {m.uci(): round(float(p[engine.all_moves_dict[own(m)]]), 7) for m in board.legal_moves}
    result.append({
        "name": name, "startFen": fen, "line": moves, "fens": fens[-8:], "rating": rating,
        "win": round(win, 7), "draw": round(draw, 7), "loss": round(loss, 7),
        "moves": dict(sorted(chances.items(), key=lambda x: -x[1])),
    })
with open(out, "w") as f:
    f.write("[\n" + ",\n".join(json.dumps(r) for r in result) + "\n]\n")
print(len(result), "positions")
