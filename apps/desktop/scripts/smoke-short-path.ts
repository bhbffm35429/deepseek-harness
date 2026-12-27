/** Short-path Windows copy for the packaged-runtime smoke. */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const COPY_PREFIX = 'dsh-psmoke-'

interface SmokeTreeDigest {
  readonly files: number
  readonly bytes: number
  readonly sha256: string
}

function compareText(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

async function hashFile(path: string): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length
    hash.update(chunk)
  }
  return { bytes, sha256: hash.digest('hex') }
}

async function digestSmokeTree(root: string): Promise<SmokeTreeDigest> {
  const records: string[] = []
  let files = 0
  let bytes = 0
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name)
    const relativePath = relative(root, path).replaceAll('\\', '/')
    if (entry.isDirectory()) {
      records.push(`D\0${relativePath}\n`)
      continue
    }
    if (!entry.isFile()) {
      throw new Error(`desktop runtime: short-path smoke copy encountered a non-file entry: ${relativePath}`)
    }
    const file = await hashFile(path)
    records.push(`F\0${relativePath}\0${file.bytes}\0${file.sha256}\n`)
    files += 1
    bytes += file.bytes
  }
  records.sort(compareText)
  const digest = createHash('sha256')
  for (const record of records) digest.update(record)
  return { files, bytes, sha256: digest.digest('hex') }
}

function shortTempParent(): string {
  const candidates = [
    process.env.LOCALAPPDATA === undefined ? undefined : join(process.env.LOCALAPPDATA, 'Temp'),
    tmpdir(),
  ].filter((candidate): candidate is string => candidate !== undefined && existsSync(candidate))
  candidates.sort((left, right) => left.length - right.length)
  return candidates[0] ?? tmpdir()
}

/**
 * Copy an unpacked Windows application to a private short temporary path, verify every file and directory
 * against a SHA-256 tree digest, run the packaged smoke against that copy, and remove only the temporary
 * directory afterwards. The copy avoids Python DLL load failures caused by Windows MAX_PATH.
 * @param sourceRoot - Unpacked application root (the directory containing the executable and `resources`).
 * @param run - Packaged smoke callback receiving the root of the verified copy.
 * @param temporaryParent - Existing directory for the copy; defaults to the shortest available temp candidate.
 * @returns The callback result after the temporary copy has been removed.
 */
export async function withWindowsShortPathCopy<T>(
  sourceRoot: string, run: (copyRoot: string) => Promise<T>, temporaryParent = shortTempParent(),
): Promise<T> {
  const source = resolve(sourceRoot)
  const parent = resolve(temporaryParent)
  if (parent === source || parent.startsWith(`${source}${sep}`)) {
    throw new Error('desktop runtime: short-path smoke copy must live outside the application tree')
  }
  const before = await digestSmokeTree(source)
  const workspace = await mkdtemp(join(parent, COPY_PREFIX))
  try {
    if (dirname(workspace) !== parent || !basename(workspace).startsWith(COPY_PREFIX)) {
      throw new Error(`desktop runtime: refusing to remove unexpected short-path smoke directory: ${workspace}`)
    }
    const copyRoot = join(workspace, 'app')
    await cp(source, copyRoot, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
    const after = await digestSmokeTree(copyRoot)
    if (after.files !== before.files || after.bytes !== before.bytes || after.sha256 !== before.sha256) {
      throw new Error(`desktop runtime: short-path smoke copy verification failed: source ${before.sha256}, copy ${after.sha256}`)
    }
    console.log(`desktop runtime: short-path smoke copy verified (${after.files} files, ${after.bytes} bytes, SHA-256 ${after.sha256})`)
    return await run(copyRoot)
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
}
