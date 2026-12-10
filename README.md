<h1 align="center">intentions</h1>

<p align="center">
  <strong>Your music, your rules.</strong><br />
  A little home for the songs you love.
</p>

<p align="center">
  <img src="https://i.ibb.co/Q3WJ4kvD/image-11.png" alt="Intentions music player banner" width="600" />
</p>

<p align="center">
  Search, lyrics, crossfade, and EQ, all in one playlist player.
</p>

<h2 align="center">Get started</h2>

```bash
npm install
npm run dev
```

Open [localhost:3000](http://localhost:3000) and press play.

## Upload media

Copy `.env.example` to `.env.local` and add your Supabase secret key. Keep local media in `public/audio`, `public/lyrics`, and `public/covers`; Git ignores audio, LRC, and cover files, while YAML lyric files are tracked. LRC lyrics sync by line; YAML lyrics support word-level timing. Run `npm run upload:media` to upload media, or pass specific paths after `--`. Add new track metadata in `src/data/tracks.ts`.

## Supabase availability

Vercel Cron requests a small public Storage file daily to reduce the chance of a Free Plan project being paused for inactivity. In Vercel Project Settings, add a Production environment variable named `CRON_SECRET` with a random value of at least 16 characters; Vercel sends it automatically to the protected route. Hobby Cron runs once per day, with up to 59 minutes of scheduling delay. This is best-effort and Supabase does not guarantee it prevents pausing. Restore an already-paused project from the Supabase dashboard. Upgrading to Pro is the guaranteed way to prevent inactivity pauses.
