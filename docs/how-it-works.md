# How it works

Sharing, encryption and merging.

Everything is saved on the phone first. Sharing is optional.

1. Someone taps **Create a new family group**. The app makes a code of 160 random bits (32 characters).
2. Everyone else taps **Join with a code**, or opens the invite link.
3. Each change is encrypted on the phone and sent to the sync server. Other phones fetch and decrypt it.

How the keys work (`public/js/crypto.js`):

```
code (edit access) --HKDF--> view secret --HKDF--> group id, AES-256-GCM key, read token
code               --HKDF--> write token
```

The server stores the group id, SHA-256 hashes of the two tokens, and a list of encrypted blobs. It never receives the code or the key. The invite link keeps the code after the `#`, which browsers never send to a server.

Merging: every change sets fields on an item, stamped with a hybrid logical clock. For each field the later stamp wins. Applying the same change twice does nothing, so a retry or a duplicate is harmless. Deleting is a flag, so deletes sync and can be undone.

Changes from far in the future are held back: a stamp more than 24 hours ahead of the phone's clock waits until the clock catches up, so one phone with a wrong date cannot freeze everyone's clock or make its edits win forever. Every value is checked against one schema (`public/js/schema.js`) before it is stored, whether it was typed, synced or restored from a backup. Fields and item types written by a newer version of the app are kept (size-limited), so an older phone never erases them.

**Compaction.** The server keeps a log of encrypted changes. Once it grows past a few hundred entries, a phone that is fully up to date replaces it with an encrypted snapshot of the current state. The server only accepts this if nothing was added since that phone last read the log, so a snapshot can never drop a change. Other phones notice the new "epoch" and read the snapshot from the start. A group that hits its size limit compacts itself automatically.

**Changing the code.** _Settings → Change group code_ makes a new code, moves everything to a new group and closes the old one. Anyone who only has the old code loses access (the server answers "closed" and the old group cannot be re-created). Use it to remove someone from the group. Everyone who should stay needs the new code.

See also [Security](security.md).
