# Turning on shared stats

This copy is already connected, to the Firebase project `scoop-stats`. The steps below are for starting over with another project.

Shared stats use a free Firebase database (Cloud Firestore, Spark plan, no card needed). The free plan
allows 50,000 reads and 20,000 writes a day. Phones download only what changed, so a play group stays far below that.

1. Go to https://console.firebase.google.com and create a project. Google Analytics is not needed.
2. Open **Firestore Database**, choose **Create database**, pick the Standard edition if asked, keep the
   database ID as `(default)`, choose a location near you, and start in **production mode**.
3. Open the **Rules** tab, replace everything with the contents of [`firestore.rules`](firestore.rules), and publish.
4. Copy the **Project ID** from Project settings into `projectId` in [`hub-config.js`](hub-config.js).
5. Change the `CACHE` name at the top of `sw.js` (any new value) so installed phones pick up the change, then deploy.

The stats site is then at `stats/` next to the app.

## First use

One person opens **Stats > Set up** in the app and starts a group. Everyone else taps **Set up** and pastes the
invite link or code. Each phone's existing games are added, and players and decks with the same name are matched.

## Good to know

- The group code is the only key. Anyone who has it can read, add and delete that group's games. Do not commit it here.
- The project ID is not a secret. It is visible to anyone who opens the app.
- Deleting a game leaves an empty marker in the database so the deletion reaches every phone.
- The copy of Scoop on claude.ai keeps its own separate data. Move it with **Export data** there and **Import data** here.
