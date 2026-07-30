# systemd deployment

Copy the units to `/etc/systemd/system`, install the executable at `/usr/local/bin/spotauto`, and place `config.yaml` in `/etc/spotauto/`. Enable the timer with `systemctl enable --now spotauto-sync.timer`.

`spotauto sync` is deliberately short lived and never opens OAuth. Use `spotauto auth` interactively after registering the local loopback callback in Spotify. The web socket is local-only; put Traefik or Tailscale authentication in front of it before exposing it.
