'use strict';
// Loads WoWSims' .proto files with protobufjs, so the site can talk to its own sim server in the sim's own format.
const path = require('node:path');
const protobuf = require('protobufjs');

function loadRoot(dir) {
  const root = new protobuf.Root();
  const pbDir = path.dirname(require.resolve('protobufjs'));
  root.resolvePath = (origin, target) => (target.startsWith('google/') ? path.join(pbDir, target) : path.join(dir, target));
  root.loadSync('api.proto');
  root.resolveAll();
  return root;
}
module.exports = { loadRoot };
