/**
 * How much a ZIP inflates to, read from its directory alone: an .xlsx is one,
 * and SheetJS inflates all of it before it can be asked anything.
 *
 * Nothing is inflated here. The sizes are the ones the file declares.
 */

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
/** The end record, and the longest comment that may follow it. */
const END_SEARCH_BYTES = 22 + 0xffff;

/** Inflated size of every file in the archive, in bytes; `null` when it has no readable directory. */
export function inflatedSizes(archive: Buffer): number[] | null {
  let end = -1;
  for (let at = archive.length - 22; at >= Math.max(0, archive.length - END_SEARCH_BYTES); at--) {
    if (archive.readUInt32LE(at) === END_OF_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end < 0) return null;

  const sizes: number[] = [];
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (at + 46 > archive.length || archive.readUInt32LE(at) !== DIRECTORY_ENTRY) return null;
    // 0xffffffff sends to a ZIP64 record: over 4 GB, which is all there is to know.
    sizes.push(archive.readUInt32LE(at + 24));
    at += 46 + archive.readUInt16LE(at + 28) + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return sizes;
}
