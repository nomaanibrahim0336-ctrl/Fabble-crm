# Oracle Cloud firewall — worker VM

Two layers gate traffic on an OCI compute instance: the **Security List**
(cloud-level, on the VCN) and the VM's own **iptables/netfilter** rules.
`setup-oracle-vm.sh` handles the second layer automatically — this doc is
for the first, which only the OCI Console can do.

## What actually needs to be open

- **SSH (22/tcp)** — restrict the source CIDR to your own IP, not `0.0.0.0/0`.
  Check your current IP at https://ifconfig.me and use `<that-ip>/32`.
- **Redis TLS front door (6380/tcp)** — needs `0.0.0.0/0` (or as close as
  you can get): apps/web on Vercel connects to Redis directly to enqueue
  jobs, and Vercel doesn't publish a fixed outbound IP range without the
  paid Static IP add-on. The security boundary here is `requirepass` + TLS,
  not the firewall.
- **HTTP (80/tcp)** — only for Let's Encrypt's renewal challenge (certbot).
  Can stay open permanently; nothing else listens on it.
- **Raw Redis (6379/tcp) is never opened.** Redis binds to `127.0.0.1` only
  — stunnel is the only public-facing listener, forwarding decrypted
  traffic to Redis over loopback.

## OCI Security List (Console)

Networking → Virtual Cloud Networks → your VCN → Security Lists → the
list attached to this VM's subnet → Ingress Rules:

| Source CIDR      | Protocol | Dest Port | Purpose                          |
|-------------------|----------|-----------|-----------------------------------|
| `<your-ip>/32`     | TCP      | 22        | SSH                               |
| `0.0.0.0/0`        | TCP      | 6380      | Redis TLS front door (stunnel)    |
| `0.0.0.0/0`        | TCP      | 80        | Let's Encrypt renewal (certbot)   |

Do **not** add a rule for 6379 — plain Redis must never be reachable from
outside the VM.
