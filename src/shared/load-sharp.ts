import type sharp from 'sharp';

/**
 * Electron on glibc Linux dynamically links system GLib, which collides with
 * stock `sharp`'s statically bundled libvips GLib symbols (and `RTLD_DEEPBIND`
 * triggers PartitionAlloc `double free` inside UtilityProcess). On Linux x64
 * under Electron, load `@janhapke/sharp-electron`, whose libvips build avoids
 * both collisions; use unmodified `sharp` everywhere else.
 */
export function loadSharp(): typeof sharp {
  if (process.platform === 'linux' && process.arch === 'x64' && process.versions.electron) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('@janhapke/sharp-electron') as typeof sharp;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('sharp') as typeof sharp;
}
