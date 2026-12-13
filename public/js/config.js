// Where the collab server lives. Local and LAN pages talk to a server on the
// same machine (port 3001) so phones on the home network can play against a
// dev server; anywhere else uses the hosted one.

const HOSTED_URL = 'https://curdle-collab.onrender.com'; // must match the Render service URL and the CSP connect-src in render.yaml; update both if the service is renamed or Render assigns a different subdomain
const LAN_ADDRESS = /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./;

export function collabUrlFor(hostname) {
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1' || LAN_ADDRESS.test(hostname);
  return isLocal ? `http://${hostname}:3001` : HOSTED_URL;
}

// `location` is absent under node --test, which only exercises collabUrlFor.
export const COLLAB_URL = collabUrlFor(typeof location === 'undefined' ? '' : location.hostname);
