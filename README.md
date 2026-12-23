# Kage

[![Version](https://img.shields.io/github/v/tag/jesu-m0/kage?label=version)](https://github.com/jesu-m0/kage/tags)

A live TV player for your home server. You bring an M3U playlist and, if you like, a
TV guide; Kage plays them in the browser, on your phone and on the TV.

<p align="center">
  <img src="docs/home.png" width="720" alt="Home">
</p>
<p align="center">
  <img src="docs/watch.png" width="355" alt="Watching a channel">
  <img src="docs/guide.png" width="355" alt="TV guide">
</p>
<p align="center">
  <img src="docs/tv.png" width="500" alt="On the TV">
  <img src="docs/remote.png" width="130" alt="The phone as a remote">
</p>

**Kage comes with no channels**, only two open test videos. It doesn't include, link to or
recommend any source: use playlists you have the right to watch.

The interface is in English and Spanish: it follows your browser, and Settings switches it.

## Features

- **M3U playlists**, by address or file. Pick the groups you want; Kage re-reads them daily.
  Channels with the same name become one channel with several sources.
- **TV guide** (XMLTV): what's on now and next, a full grid, and search by programme.
- **TV mode**: screens made for a remote control, in the TV's own browser. The TV signs in with
  a code from your phone, and your phone can drive it.
- **Knows what works.** Kage tries channels in the background and marks the ones that play. It
  only tries playlist channels when you ask, because many providers allow a single connection.
- **Accounts**: everyone has their own favourites and "continue watching".
- **Optional extras**, off until you set them up: Acestream (P2P) links, and a VPN switch that
  works with any provider [gluetun](https://github.com/qdm12/gluetun) supports.

## Run it

You need Docker with Compose 2.24 or newer.

```bash
git clone https://github.com/jesu-m0/kage.git
cd kage
docker compose up -d
```

Open <http://localhost:3000>, or your server's address from another device. The first visit
creates the administrator account, so do it right away. Then, in **Settings**:

1. **Playlists**: paste the address of your M3U and tick the groups you want. If you don't have
   one, [TDTChannels](https://www.tdtchannels.com/) publishes a list of the free-to-air channels
   that Spanish broadcasters stream themselves.
2. **TV guide**: paste an XMLTV address. Many playlists bring their own.
3. **Users**: add the rest of the house.

On the TV, open `/tv` in its browser.

Everything Kage knows is in the `kage-data` volume (SQLite). To update:
`git pull && docker compose pull && docker compose up -d`.

Kage itself is one container, so without the optional extras plain Docker works too:

```bash
docker run -d --name kage --restart unless-stopped \
  -p 3000:3000 -v kage-data:/data ghcr.io/jesu-m0/kage
```

### What plays

HLS (`.m3u8`) streams your browser can decode, normally H.264 and AAC. Kage doesn't transcode.
Films and series in a playlist are left out, and so are bare TS, DASH, RTMP and DRM.

### From outside your home

Kage speaks plain HTTP. Put it behind a reverse proxy with HTTPS (Caddy, Traefik, nginx) or
reach it over something like Tailscale. The video goes through your server, so your upload
speed is the limit.

## Optional: Acestream

Copy [`.env.example`](.env.example) to `.env`, set `COMPOSE_PROFILES=acestream` and run
`docker compose up -d`. Then put `http://acestream:6878` in Settings → Acestream. The engine only
runs on x86-64. Acestream is peer to peer: while you watch, you also upload.

## Optional: VPN

Kage's own traffic can go out through a VPN, switched on and off from the top bar for everyone.

1. Copy [`vpn.env.example`](vpn.env.example) to `vpn.env` and fill in your provider's details.
2. In `.env`, set `COMPOSE_PROFILES=vpn` and a `VPN_CONTROL_API_KEY` you make up.
3. `docker compose up -d`, and in Settings → VPN: proxy `http://vpn:8888`, tick gluetun, control
   server `http://vpn:8000`.

Any other HTTP proxy works too, without choosing the country. By default, if the VPN drops, no
channel opens until it's back. Acestream needs its own engine inside the VPN: use the
`vpn-acestream` profile and `http://vpn:6878`. It has been used for real with Proton VPN; other
providers have only been tested against a simulated gluetun, so please report how yours goes.

## Login

`AUTH_MODE`, in `.env`:

- **`local`** (default): Kage's own accounts.
- **`proxy`**: an authenticating reverse proxy (Authelia, Authentik, oauth2-proxy…) sends the user
  in the `Remote-User` header. Kage trusts it, so it must not be reachable any other way.
- **`none`**: no login, everyone is an administrator. Only for a network you trust.

The other variables are explained in [`.env.example`](.env.example). What you set there can't be
changed in Settings.

## How it's built

- `api.kage/`: Express and SQLite. It fetches the playlists, rewrites them so that every segment
  goes through signed addresses, and keeps the guide, the accounts and the source checker.
  `npm test` runs the tests.
- `ui.kage/`: Next.js 14 and hls.js. It proxies `/api/*`, so the browser talks to one address.

Both run in the same container (`start.sh`). To build the image yourself:
`docker compose up -d --build`.

**Translations.** Texts are written in Spanish inside `t('…')`, and that Spanish text is the key:
`ui.kage/lib/i18n/en-*.js` maps it to English. The rules are at the top of `ui.kage/lib/i18n.js`,
and `node tools/check-i18n.mjs`, from `ui.kage/`, lists what's missing.

## License

[AGPL-3.0](LICENSE). The test videos, Big Buck Bunny and Tears of Steel, are by the Blender
Foundation (CC BY 3.0) and are streamed from public test servers. Not affiliated with Acestream,
gluetun, TDTChannels or any broadcaster.
