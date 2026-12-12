//! Which address the channel's socket uses.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};

/// This computer's IPv4 address on the route to the internet. No packet is
/// sent: `connect` on a UDP socket only picks the route and source address.
pub fn lan_ipv4() -> Option<Ipv4Addr> {
    route_from(("1.1.1.1", 53))
}

fn route_from(to: impl std::net::ToSocketAddrs) -> Option<Ipv4Addr> {
    let s = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    s.connect(to).ok()?;
    match s.local_addr().ok()?.ip() {
        IpAddr::V4(v) if !v.is_unspecified() => Some(v),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_route_to_a_local_address_is_loopback() {
        assert_eq!(route_from(("127.0.0.1", 9)), Some(Ipv4Addr::LOCALHOST));
        // An IPv6 destination has no IPv4 route from an IPv4 socket.
        assert_eq!(route_from(("::1", 9)), None);
        // Whatever the computer's network, lan_ipv4 never gives 0.0.0.0.
        assert_ne!(lan_ipv4(), Some(Ipv4Addr::UNSPECIFIED));
    }
}
