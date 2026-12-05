const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** 1536 -> "1.5 KB" (base 1024, like Finder/Explorer disk usage). */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "?";
  let i = 0;
  while (n >= 1024 && i < UNITS.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)} ${UNITS[i]}`;
}

/** "100MB", "1.5 GB", "500k" -> bytes. Returns null when invalid. */
export function parseSize(s) {
  const m = String(s).trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)(i?b)?$/i);
  if (!m) return null;
  const pow = { "": 0, k: 1, m: 2, g: 3, t: 4 }[m[2].toLowerCase()];
  return Math.round(Number(m[1]) * 1024 ** pow);
}

const DUR = { h: 3_600_000, d: 86_400_000, w: 604_800_000, m: 2_592_000_000, y: 31_536_000_000 };

/** "30d", "6w", "3m", "1y", "12h" -> milliseconds. Returns null when invalid. */
export function parseDuration(s) {
  const m = String(s).trim().match(/^(\d+(?:\.\d+)?)\s*([hdwmy])$/i);
  return m ? Number(m[1]) * DUR[m[2].toLowerCase()] : null;
}

/** Milliseconds -> "3d", "5w", "4mo", "2y". */
export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "?";
  const d = ms / DUR.d;
  if (d < 1) return "today";
  if (d < 14) return `${Math.floor(d)}d`;
  if (d < 60) return `${Math.floor(d / 7)}w`;
  if (d < 365) return `${Math.floor(d / 30)}mo`;
  return `${(d / 365).toFixed(d < 3650 ? 1 : 0).replace(/\.0$/, "")}y`;
}

/** Minimal glob: `**` any path, `*` within a segment, `?` one char. Matches the path or anything under it. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      re += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}(/.*)?$`);
}
