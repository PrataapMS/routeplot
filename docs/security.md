# Security

- Content is end-to-end encrypted (AES-256-GCM, keys from HKDF). The server holds only token hashes and blobs it cannot read; a blob changed by the server fails to decrypt and is skipped.
- Nothing typed is ever inserted as HTML (`h()` in `public/js/ui.js` adds text nodes only), and the CSP allows scripts and styles only from the app's own origin.
- An invite link carries a server address. When it points somewhere other than the app's own server, the app names that server and asks before joining.
- Every synced or restored value goes through the schema; future-dated stamps are held back (see [How it works](how-it-works.md)).
- The debugging hook `window.__rp` exists only on `localhost`.

## Honest limits

- **Tested in Chromium only** (headless, phone-sized). Not tested on real iPhones or Safari. Check install, the date and time pickers and sharing on a real iPhone before relying on it.
- Anyone with the group code can read and edit. To remove someone, change the group code (everyone else needs the new one).
- The server can see group ids, how many changes there are, their sizes and timing, and IP addresses. It can delete or withhold data. It cannot read or alter the contents without the phones noticing (tampered blobs fail to decrypt and are skipped).
- The group code is stored on each phone in plain local storage. Whoever can open the phone's browser data can read it.
- Calendar times have no time zone unless you set one, so they show at the same clock time wherever the phone is. Set zones on international flights.
- A calendar file is a snapshot. It does not update by itself (a live feed would break the encryption).
- Data is kept in `localStorage`. That is fine for trips, but move it to IndexedDB if you add photos or documents.

To report a vulnerability, see [SECURITY.md](../SECURITY.md).
