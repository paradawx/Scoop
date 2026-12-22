# Turning on shared stats

This copy is already connected, to the Firebase project `scoop-stats`. The steps below are for starting over with another project.

Shared stats use a free Firebase database (Cloud Firestore, Spark plan, no card needed). The free plan
allows 50,000 reads and 20,000 writes a day. Phones download only what changed, so a play group stays far below that.

1. Go to https://console.firebase.google.com and create a project. Google Analytics is not needed.
2. Open **Firestore Database**, choose **Create database**, pick the Standard edition if asked, keep the
   database ID as `(default)`, choose a location near you, and start in **production mode**.
3. Open the **Rules** tab, replace everything with the contents of [`firestore.rules`](firestore.rules), and publish.
4. Copy the **Project ID** from Project settings into `projectId`, and a random 24-character code into `group`, in [`hub-config.js`](hub-config.js).
5. Change the `CACHE` name at the top of `sw.js` (any new value) so installed phones pick up the change, then deploy.

The stats site is then at `stats/` next to the app.

## How it works

Every copy of the app uses the one `group` in `hub-config.js`. There is nothing to set up on a phone: it uploads
the games it already has, matches players and decks with the same name, then stays in sync.

## Good to know

- Players and decks can be added and edited in the app or on the site. Past games can be edited in both too. Open apps and pages check for changes every
  15 seconds.
- The stats are public. Anyone with the app or the site can read and change them. Export a backup now and then.
- Repeats are merged on their own: players with the same name, and decks with the same name and owner (unless their
  commanders differ). Renaming a player to a name already in use offers to merge the two.
- To start again with empty stats, put a new 24-character code (a-z, 0-9) in `group`. Phones then upload what they hold into it.
- Deleting a game leaves an empty marker in the database so the deletion reaches every phone.
- The copy of Scoop on claude.ai keeps its own separate data. Move it with **Export data** there and **Import data** here.
