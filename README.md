# WordBridge

Words Connecting the World.

WordBridge is a realtime sample app where short words move through a shared room.
It keeps no database: words live in server memory, at most five are shown, and each
word expires after three minutes.

## Features

- No login
- No persistent database
- Realtime WebSocket updates
- Five-word rolling stream
- Three-minute automatic deletion
- External `http` and `https` links are rejected
- Displayed words are not selectable, clickable, or copyable in the UI
- Voice input through the browser Speech Recognition API when available
- Received words can be read aloud through browser speech synthesis
- Localized startup notice based on browser language
- Browser-side translation hook using the experimental Translator API when available

Translation support depends on the user's browser. If the browser does not expose
`window.Translator`, the app shows the original text and marks translation as
unavailable.

Voice input and playback also depend on browser support and user permissions.

## Run

```bash
npm install
npm run dev
```

The client runs on `http://localhost:5173` and the WebSocket server runs on
`http://localhost:4173`.

## Production

```bash
npm run build
npm start
```

The server serves the built files from `dist`.

## Safety Note

The app displays a startup notice telling users not to post personal data,
secrets, passwords, business confidential information, or illegal or harmful
content. This is product guidance, not legal advice.
