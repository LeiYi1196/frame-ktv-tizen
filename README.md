# Frame KTV

Self-hosted karaoke for Samsung TVs. The TV shows the song list and lyrics, phones scan a QR code and become microphones, song pickers and remotes. The interface is in Chinese.

自己搭的电视 K 歌：电视点歌、放歌词、打分，手机扫码当话筒和遥控器。

**No songs are included**, apart from one self-made example (Twinkle Twinkle Little Star, public domain). You run the server and add your own songs.

Based on [AllKaraoke](https://github.com/Asvarox/allkaraoke) by Aleksander Tatarczyk (MIT). The song engine, scoring and rooms come from there; the TV screens, phone screens, queue, key change, stem playback and voice relay were added here.

- `server/` – web app, rooms, microphone relay and audio server, runs in Docker
- `tv/` – the TV app: asks for your server's address once, then opens it

## What you need
- A Linux machine on your home network with Docker (host networking is required) and about 1 GB of free memory
- A domain name with HTTPS that points to that machine. Phones only allow the microphone on HTTPS pages, and YouTube doesn't play inside pages opened by IP address
- A Samsung TV with Tizen 9.0 or later
- Songs in UltraStar format

## 1. Server
```
git clone https://github.com/LeiYi1196/frame-ktv-tizen && cd frame-ktv-tizen/server
echo 'KTV_DOMAIN=ktv.example.com' > .env.local
docker compose --env-file .env.local up -d --build
```
The bundled Caddy gets a certificate for `KTV_DOMAIN` by itself if ports 80 and 443 are reachable from the internet while it does so. Already have a reverse proxy? Delete the `caddy` service and copy the three rules from `server/Caddyfile`; you then don't need `.env.local`.

There are no accounts: anyone who can open the page can use it. Keep it inside your home network, and don't expose ports 3010, 3011 and 3480.

## 2. TV app
Use [Apps2Samsung](https://apps2samsung.com/): add this repository under Settings > Installing > Your sources. Or run `python3 build.py` and install the unsigned `.wgt`; Apps2Samsung signs it with your own certificate.
Open the app, type your server's address, done. To change it later, press OK on 改地址 while the app is connecting.

## 3. Songs
Put UltraStar `.txt` files in `server/songs/` (subfolders are fine) and restart: `docker compose restart ktv`. The log lists every song with its id, and says why a file was skipped.

Sound comes from one of two places:
- **YouTube**: a line such as `#VIDEO:v=VIDEO_ID` in the song file
- **Your own audio**: `server/stems/<id>.inst.webm` (backing track) and `<id>.voc.webm` (vocals), both Opus, plus an entry in `server/stems/index.json`: `{ "<id>": { "v": 1 } }`. This also enables key change, and turning the original vocals on or off. Raise `v` when you replace a file

An `#MP3:` line is ignored. Only add songs you have the right to use.

## Remote keys
Song list: D-pad = move, OK = select, Back twice = exit. While singing: OK = pause, left / right = ±10 s, up / down = microphone volume, Back = menu.

## Limits
- Tested so far: the container's pages, song import and audio, and a full song with a TV-sized browser and a simulated phone. This public TV app (0.2.0) has not been run on a TV yet; the private version it comes from runs on The Frame QE55LS03FA with Tizen 9.0. Reports are welcome
- Voices played back through the TV arrive with a noticeable delay
- Voice search from the TV remote needs a separate helper on the TV, which is not included

## License
MIT, see [LICENSE](LICENSE). The `server/` folder keeps the upstream copyright. Key change uses the npm package soundtouchjs (LGPL-2.1). Usage statistics that upstream sends to PostHog are switched off here.
