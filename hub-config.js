/* Shared stats hub settings.
 * Leave projectId empty and Scoop works exactly as before, saving on the device only.
 * To turn the hub on, put the Firebase project ID here (see HUB-SETUP.md). It is not a secret. */
window.SCOOP_HUB = {
  projectId: 'scoop-stats',
  /* only for testing against a local emulator, e.g. 'http://localhost:8080' */
  host: ''
};
