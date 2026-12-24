# Family website

A private site for one family. Static pages (GitHub Pages, from `docs/`) with Supabase for sign-in, data and files.

This repository is public, so it holds code only. Never commit names, photos, letters, passwords or a Supabase secret key.

- `docs/`: the site. `assets/app.js` has every screen, `assets/media.js` prepares photos, clips and recordings, `assets/config.js` has the public project address and publishable key.
- `supabase/001_schema.sql`: tables, access rules and the private file bucket.
- `tests/`: `run.sh` starts a local copy, `access.mjs` checks who can open what.

## Who sees what
- Everything a member adds is private until they press "Share with family".
- A letter is invisible to its recipient until the writer gives it.
- Deleting hides an item; the owner can put it back from Account.
- Whoever has access to the Supabase project can read everything in it, letters included.

## Reset a password
In the Supabase SQL editor, using the member's existing login name:

```sql
select private.add_member('login', 'a-temporary-password', 'Name', 'plain', false, false, 1);
```

For an existing member only the password changes, and they choose a new one at the next sign-in.
