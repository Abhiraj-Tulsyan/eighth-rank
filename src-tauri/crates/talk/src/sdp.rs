//! SDP text helpers.
//!
//! - **str0m 0.26.0's candidate order.** Cloudflare's SFU writes an ICE
//!   candidate's extensions as `… typ host ufrag <u> generation 0`; str0m's
//!   parser expects them in a fixed order (`generation` before `ufrag`) and
//!   silently drops the candidate otherwise, so ICE never connects (Cloudflare's
//!   own errata for its str0m example; fixed upstream in str0m #1218, not
//!   released). Every SDP from the server is rewritten into str0m's order.
//! - **Privacy.** No `a=candidate` line leaves the app: the SFU learns our
//!   address from the connectivity checks themselves (the trial: 20 of 20
//!   connects), so no private LAN address ever passes the signalling server.

/// The order of candidate extensions str0m 0.26.0 parses (src/sdp/parser.rs).
const STR0M_ORDER: [&str; 7] = [
    "raddr",
    "rport",
    "tcptype",
    "generation",
    "network-id",
    "ufrag",
    "network-cost",
];

fn lines(sdp: &str) -> impl Iterator<Item = &str> {
    sdp.split('\n')
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.is_empty())
}

/// Every `a=candidate:` line with its extensions in str0m's order (unknown
/// extensions dropped: str0m would refuse the whole line).
pub fn fix_candidate_order(sdp: &str) -> String {
    let mut out = String::with_capacity(sdp.len());
    for line in lines(sdp) {
        if let Some(body) = line.strip_prefix("a=candidate:") {
            let toks: Vec<&str> = body.split(' ').filter(|t| !t.is_empty()).collect();
            if toks.len() >= 8 && toks[6] == "typ" {
                let mut rebuilt = format!("a=candidate:{}", toks[..8].join(" "));
                let ext: Vec<(&str, &str)> = toks[8..]
                    .chunks_exact(2)
                    .map(|pair| (pair[0], pair[1]))
                    .collect();
                for key in STR0M_ORDER {
                    if let Some((k, v)) = ext.iter().find(|(k, _)| *k == key) {
                        rebuilt.push_str(&format!(" {k} {v}"));
                    }
                }
                out.push_str(&rebuilt);
                out.push_str("\r\n");
                continue;
            }
        }
        out.push_str(line);
        out.push_str("\r\n");
    }
    out
}

/// The SDP without any `a=candidate` or `a=end-of-candidates` line.
pub fn strip_candidates(sdp: &str) -> String {
    let mut out = String::with_capacity(sdp.len());
    for line in lines(sdp) {
        if line.starts_with("a=candidate:") || line == "a=end-of-candidates" {
            continue;
        }
        out.push_str(line);
        out.push_str("\r\n");
    }
    out
}

/// The first `a=ice-ufrag:` of an SDP: which ICE agent (which server
/// session) wrote it.
pub fn ice_ufrag(sdp: &str) -> Option<&str> {
    lines(sdp)
        .find_map(|l| l.strip_prefix("a=ice-ufrag:"))
        .map(str::trim)
}

/// The `a=candidate` lines of an SDP.
#[cfg(test)]
pub fn candidate_lines(sdp: &str) -> Vec<&str> {
    lines(sdp)
        .filter(|l| l.starts_with("a=candidate:"))
        .collect()
}

/// The first `a=mid:` of an `m=audio` section.
#[cfg(any(test, feature = "testing"))]
pub fn first_audio_mid_of(sdp: &str) -> Option<&str> {
    first_audio_mid(sdp)
}

/// The first `a=mid:` of an `m=audio` section.
#[cfg(any(test, feature = "testing"))]
pub fn first_audio_mid(sdp: &str) -> Option<&str> {
    let mut audio = false;
    for line in lines(sdp) {
        if let Some(m) = line.strip_prefix("m=") {
            audio = m.starts_with("audio ");
        } else if audio && let Some(mid) = line.strip_prefix("a=mid:") {
            return Some(mid.trim());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ice_ufrag_names_the_session() {
        assert_eq!(ice_ufrag(HEAD), Some("abcd"));
        assert_eq!(ice_ufrag("v=0\r\nm=audio 9 x 111\r\n"), None);
    }

    const HEAD: &str = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\na=ice-lite\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=rtcp-mux\r\na=mid:0\r\na=ice-ufrag:abcd\r\na=ice-pwd:abcdefghijklmnopqrstuvwx\r\na=fingerprint:sha-256 4A:AD:B9:B1:3F:82:18:3B:54:02:12:DF:3E:5D:49:6B:19:E5:7C:AB:4A:AD:B9:B1:3F:82:18:3B:54:02:12:DF\r\na=setup:passive\r\na=recvonly\r\na=rtpmap:111 opus/48000/2\r\n";

    fn str0m_candidates(sdp: &str) -> usize {
        let a = str0m::change::SdpAnswer::from_sdp_string(sdp).unwrap();
        a.session.ice_candidates().count()
            + a.media_lines
                .iter()
                .map(|m| m.ice_candidates().count())
                .sum::<usize>()
    }

    /// The candidate as Cloudflare's SFU writes it (`ufrag` before
    /// `generation`): str0m 0.26.0 drops it; after the rewrite it keeps it.
    /// When str0m keeps the raw line, the bug is fixed upstream and the
    /// rewrite can go.
    #[test]
    fn str0m_drops_ufrag_before_generation_and_the_fix_restores_it() {
        let bad = format!(
            "{HEAD}a=candidate:1 1 udp 2130706431 162.159.207.1 1234 typ host ufrag abcd generation 0\r\n"
        );
        let good = fix_candidate_order(&bad);
        assert!(good.contains("typ host generation 0 ufrag abcd"));
        assert_eq!(str0m_candidates(&bad), 0, "str0m 0.26.0 drops it");
        assert_eq!(str0m_candidates(&good), 1);
        // Already in order, unknown extensions dropped, odd lines kept as they are.
        let odd = "a=candidate:1 1 udp 1 1.2.3.4 5 typ host raddr 0.0.0.0 rport 9 foo bar\r\na=candidate:short\r\n";
        assert_eq!(
            fix_candidate_order(odd),
            "a=candidate:1 1 udp 1 1.2.3.4 5 typ host raddr 0.0.0.0 rport 9\r\na=candidate:short\r\n"
        );
    }

    #[test]
    fn no_candidate_leaves_and_lines_end_in_crlf() {
        let s = "v=0\na=candidate:1 1 udp 1 192.168.1.9 5 typ host\r\na=candidate:2 1 udp 1 5.6.7.8 9 typ srflx raddr 1.2.3.4 rport 5\r\na=end-of-candidates\r\na=mid:0\n";
        let o = strip_candidates(s);
        assert_eq!(o, "v=0\r\na=mid:0\r\n");
        assert!(candidate_lines(&o).is_empty());
        assert_eq!(candidate_lines(s).len(), 2);
    }

    #[test]
    fn the_first_audio_mid() {
        assert_eq!(first_audio_mid(HEAD), Some("0"));
        let video_first =
            "m=video 9 X 96\r\na=mid:v\r\nm=audio 9 X 111\r\na=mid:a1\r\na=mid:a2\r\n";
        assert_eq!(first_audio_mid(video_first), Some("a1"));
        assert_eq!(first_audio_mid("v=0\r\n"), None);
    }
}
