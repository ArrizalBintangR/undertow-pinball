// Maps the page's importmap names to ./vendor so scene modules load unchanged in Node.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
export const ROOT = path.resolve(import.meta.dirname, '../..');
const map = { three: 'three.module.js', 'three-addons': 'addons.js', 'three-mesh-bvh': 'three-mesh-bvh.js' };
registerHooks({ resolve: (s, ctx, next) => (map[s] ? { url: pathToFileURL(path.join(ROOT, 'vendor', map[s])).href, shortCircuit: true } : next(s, ctx)) });
