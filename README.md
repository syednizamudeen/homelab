# Homelab

Docker stack for an old laptop (HP Pavilion 15, Intel i7, 16 GB RAM). Home network only.

| Service | Address | Purpose |
|---|---|---|
| Home Assistant | `http://LAN_IP:8123` | Smart home (optional) |
| n8n | `http://LAN_IP:5678` | Automations |
| Uptime Kuma | `http://LAN_IP:3001` | Monitoring and alerts |
| Jellyfin | `http://LAN_IP:8096` | Movies on the TV |
| Samba | `smb://LAN_IP/media` | Upload movies |
| AdGuard Home | `http://LAN_IP:3000` | Ad blocking |
| NetAlertX | `http://LAN_IP:20211` | Devices on the WiFi |
| Beszel | `http://LAN_IP:8090` | Laptop CPU, RAM, disk |
| Ollama | `http://ollama:11434` from n8n | Local AI, not open to the network |
| Playwright | `http://playwright:3000` from n8n | Browser automations, not open to the network |

## 1. Prepare the laptop

Install Ubuntu Server, then reserve a fixed IP for the laptop in your router.

Install Docker and let your user run it (log out and in afterwards):

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
```

Keep the laptop running with the lid closed, then reboot:

```bash
sudo mkdir -p /etc/systemd/logind.conf.d
printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\n' | sudo tee /etc/systemd/logind.conf.d/lid.conf
```

## 2. Deploy

```bash
git clone <your-repo-url> homelab
cd homelab
./setup.sh
```

`setup.sh` creates `.env` with the laptop's IP, graphics group and a random password for the shared
folder, and creates `/srv/media`. Check `.env` before starting.

**Home Assistant still on the Raspberry Pi?** Set `COMPOSE_PROFILES=` (blank) in `.env`, so two
copies don't control the same devices.

```bash
docker compose up -d
docker compose ps
```

## 3. Set up each app straight away

Most of these let the first visitor create the admin account, so do this right after starting.

- **n8n, Uptime Kuma, Home Assistant, Beszel:** open each one and create your account.
- **AdGuard Home:** in the wizard, keep the admin web port at **3000**. Test it on one phone before
  making it your router's DNS server. If the laptop is off, DNS stops too.
- **Jellyfin:** add `/media/movies` and `/media/shows` as libraries. Under Playback > Transcoding,
  choose VA-API for a 4th-gen i7 (i7-4xxx) or QSV for a 5th-gen (i7-5xxx), and tick only H.264.
- **NetAlertX:** has no password by default. Turn one on in its settings.

## 4. Local AI

```bash
docker exec ollama ollama pull qwen3.5:2b-q4_K_M
```

In n8n, use `http://ollama:11434`. In Home Assistant, use `http://127.0.0.1:11434`.

## 5. Laptop monitoring

In Beszel, click Add System and use `/beszel_socket/beszel.sock` as the host. Put the key and token
in `.env`, add `agent` to `COMPOSE_PROFILES` (for example `homeassistant,agent`), then run
`docker compose up -d`.

## 6. Browser automations

Each file in `playwright/automations/` is one automation. `sample-login.js` logs in to a practice
site and returns its product list. Test it from the laptop:

```bash
docker exec n8n wget -qO- --post-data='' http://playwright:3000/run/sample-login
```

To run it from n8n, connect a **Schedule Trigger** to an **HTTP Request** node:

- Method `POST`, URL `http://playwright:3000/run/sample-login`
- Optional JSON body, such as `{"limit": 3}`. The script receives it as `input`.

The data comes back in `result`. If the script fails, the node fails and shows the error.

To add your own, copy the sample to a new file, such as `new-movies.js`, and call `/run/new-movies`.
Use lowercase letters, numbers and dashes in the name. No restart needed.

For a website login, put the values in `.env`, then list them under `environment` for `playwright`
in `compose.yaml` and run `docker compose up -d`:

```yaml
MOVIE_USER: "${MOVIE_USER:?set MOVIE_USER in .env}"
MOVIE_PASS: "${MOVIE_PASS:?set MOVIE_PASS in .env}"
```

In the script, read them as `process.env.MOVIE_USER` and `process.env.MOVIE_PASS`.

Automations run one at a time and stop after 4 minutes. Space out the schedules, because n8n gives up
after 5 minutes, including time spent waiting in the queue.

## Update

```bash
git pull
docker compose pull
docker compose up -d --build
```

To update Playwright, change its version in both `playwright/Dockerfile` and
`playwright/package.json`.

## Keep it home-only

- Don't forward ports on the router. Turn off UPnP and keep the IPv6 firewall on.
- Ports published by Docker bypass `ufw`, so don't rely on it.

## Backups

Git holds only the setup, not your data. Back up these separately:

- `.env` and the app folders next to `compose.yaml`
- the Docker volumes `homelab_n8n_data` and `homelab_netalertx_data`
- `/srv/media`
