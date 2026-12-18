# Cahrealfrfr

A static multiplayer party game built with plain HTML, CSS, and JavaScript.
Firebase Realtime Database keeps rooms synchronized while the host browser
remains the authoritative game-state manager.

## Play

1. Open the site and enter your name.
2. Create a room and share its four-character code.
3. At least three players join.
4. The host starts the game.
5. Everyone except the Card Czar chooses the requested number of answer cards.
6. The Czar picks the winning answer.
7. The host advances to the next round.

Closing the host tab ends that room. Players can reconnect to an active room with
the same browser session if their connection drops.

The host's presence is stored in Realtime Database. When the host disconnects,
Firebase removes the complete room, including commands, acknowledgements,
states, and presence data. Guest disconnects only mark their presence false.

## Firebase setup

1. Create a Firebase project and a web app.
2. Create a **Realtime Database**.
3. Copy the web app config into `firebase-config.js`.
4. Set the Realtime Database rules to allow public room access:

```json
{
  "rules": {
    ".read": true,
    ".write": true
  }
}
```

The config values are public Firebase identifiers, not secrets. These broad
rules are suitable only for a prototype; use room-specific validation rules for
a production game.

## Run locally

Serve this repository with any static server:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

## GitHub Pages

Push to `main` (or run the workflow manually), then enable GitHub Pages with
**GitHub Actions** as the source. The workflow copies `index.html`, `styles.css`,
`app.js`, `firebase-config.js`, and `cards.json` into the Pages artifact.

No application server or build step is required. Firebase configuration is
required for live multiplayer.

## Card data

`cards.json` contains 4,661 white cards and 1,041 black cards from 71 official
packs in the public JSON Against Humanity dataset. The card writing is licensed
under CC BY-NC-SA 4.0. See [LICENSE.md](LICENSE.md) for attribution and source
details.
