# WordBridge

Words Connecting the World.

WordBridge is a no-login realtime sample app where short words reach a small
number of active listeners, then fade. It keeps no persistent database: words
live only in server memory and are cleared when the server or room stops.

## Current Sample Rules

- No login
- No persistent database
- Japan-first sample UI
- WebSocket updates only for active connected screens
- A screen pauses after 30 minutes without activity
- Paused screens disconnect and cannot receive words until the user continues
- At most five words are kept in memory
- A word is delivered to at most three active listeners
- A word is removed after reaching its delivery limit
- If no active listener exists, the word is not stored
- Enter sends the current word; Shift+Enter keeps a line break
- The composer expands as the user types multiple lines
- Displayed words are not selectable, clickable, or copyable in the UI
- Voice input uses the browser Speech Recognition API when available
- Automatic voice playback is off by default
- Browser-side translation is optional and off by default in this sample

## Safety Filters

The server rejects links, link-like domains, email addresses, IP addresses,
local hosts, file paths, executable/document file names, credentials, personal
identifiers, commands, and injection-like text.

## Testing Idle Quickly

The default idle pause is 30 minutes. For local testing, add `?idle=10` to pause
after 10 seconds:

```text
http://localhost:4173?idle=10
```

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
