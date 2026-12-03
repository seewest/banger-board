# Banger Board

Guests scan a QR code, request a song (with an optional note for the DJ), and hype (upvote) the ones they want to hear. Most hype plays first. No downvotes.

- `index.html` is the guest page the QR code opens.
- `host.html` is the host screen: the QR code (with poster downloads), the live ranking, guests' notes, and the DJ controls (Played, Remove, Clear). The whole screen stays locked until the host PIN is entered.

## How it runs

The pages are plain static files. `./deploy.sh` puts them on the server: the guest page at bangerboard.party and the host screen at host.bangerboard.party. GitHub Pages serves a backup copy. The song list lives in a Supabase project; `config.js` holds its address and public key. All the rules (one hype per phone per song, duplicate songs merge, notes only for the host, host PIN) are enforced by the database functions in `supabase/schema.sql`.

To preview locally, serve this folder with any static server, for example `python3 -m http.server 4747`, and open `http://localhost:4747/host.html`.

## Good to know

- The first person to open the host screen sets the host PIN. To reset a forgotten PIN, run `delete from public.host_settings; delete from public.host_sessions;` in the Supabase SQL editor.
- A free Supabase project pauses after about a week without use. Un-pause it from the Supabase dashboard before a gig.
- Voting is tied to the phone's browser, not to an account, so it is an honour system: fine for a party, not for an election.
