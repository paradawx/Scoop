/* Shared stats hub settings.
 * Leave projectId empty and Scoop works exactly as before, saving on the device only.
 * To turn the hub on, put the Firebase project ID here (see HUB-SETUP.md). It is not a secret. */
window.SCOOP_HUB = {
  projectId: 'scoop-stats',
  /* Every copy of the app shares this one set of stats, with nothing to set up. It is public, like this file:
   * anyone who has the app or the site can see and change the stats. */
  group: '7wykxyn8m7yq8u6xxe2esg9k',
  /* only for testing against a local emulator, e.g. 'http://localhost:8080' */
  host: ''
};
