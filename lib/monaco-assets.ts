import fs from "fs";
import path from "path";

/**
 * The file editor runs Monaco's prebuilt AMD build (`monaco-editor/min/vs`),
 * served by this server at /api/monaco/vs/ instead of a CDN: Pi Web works
 * offline and behind its login, and the editor's version is the one installed.
 * The build never goes through Next's bundler (thousands of modules, and syntax
 * Safari 16.2 cannot parse that would then sit in our chunks).
 */

// What min/vs holds (its codicon font is inlined in the CSS). Nothing that a
// browser would run as a document of Pi Web's origin, such as HTML or SVG.
const MIME_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

let cachedRoot: string | null | undefined;

/** `min/vs` of the installed monaco-editor, looked up from the server's cwd (the package folder) upward. */
export function monacoAssetRoot(start = process.cwd()): string | null {
  if (cachedRoot !== undefined && start === process.cwd()) return cachedRoot;
  let found: string | null = null;
  let directory = path.resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(directory, "node_modules", "monaco-editor", "min", "vs");
    if (fs.existsSync(path.join(candidate, "loader.js"))) {
      found = fs.realpathSync(candidate);
      break;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  if (start === process.cwd()) cachedRoot = found;
  return found;
}

export type MonacoAsset = { filePath: string; contentType: string };

/**
 * The file a request names below the root, or null. Segments are the URL's,
 * already decoded: any that could step out (`..`, `.`, an empty one, a slash or
 * backslash inside, NUL) refuses the whole path, and the result must still be
 * a regular file below the root once links are resolved.
 */
export function resolveMonacoAsset(root: string, segments: string[]): MonacoAsset | null {
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || /[\\/\0]/.test(segment)) return null;
  }
  const contentType = MIME_TYPES[path.extname(segments[segments.length - 1]).toLowerCase()];
  if (!contentType) return null;
  let real: string;
  try {
    real = fs.realpathSync(path.join(root, ...segments));
  } catch {
    return null;
  }
  if (!real.startsWith(root + path.sep)) return null;
  try {
    if (!fs.statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  return { filePath: real, contentType };
}
