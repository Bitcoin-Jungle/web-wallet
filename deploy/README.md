# Hardened deployment

The production container is published only on the VM's Tailscale address. A
rule in Docker's `DOCKER-USER` chain permits port 3000 only from the public
reverse proxy at `100.64.0.2`.

1. Copy `.env.example` to `.env`, replace every placeholder, and run
   `chmod 600 .env`. Never commit `.env`.
2. Review `TAILSCALE_BIND_IP` and the proxy address in
   `web-wallet-firewall.service` for the target Tailnet.
3. Install and enable the firewall unit:

   ```sh
   sudo install -m 0644 web-wallet-firewall.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now web-wallet-firewall.service
   ```

4. Build and start the wallet:

   ```sh
   docker compose up -d --build
   ```

5. Confirm the container is healthy, the public proxy can reach it, and another
   Tailnet client cannot connect directly to port 3000.

The host should separately allow SSH only on `tailscale0`, disable password and
root SSH login, and keep automatic security updates enabled.
