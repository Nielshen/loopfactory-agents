/**
 * The signed-tag gate of the release workflow (docs/plan/security.md,
 * section 14): the tag is an annotated tag object, GitHub verified its
 * signature against a key of the tagger's account, and it points at the
 * commit the workflow checked out. GitHub does the verification, so the
 * runner needs no copy of the owner's public key; who may create a `v*` tag
 * at all is the tag ruleset's job.
 */
import { isRecord } from '../check/shared.ts';

/** What keeps `tag` from being a signed tag on `commit`; empty when nothing does. */
export async function signatureFindings(
  api: GhApi,
  repo: string,
  tag: string,
  commit: string,
): Promise<string[]> {
  const ref = await api(`repos/${repo}/git/ref/tags/${tag}`);
  const object = isRecord(ref) ? ref.object : undefined;
  if (!isRecord(object) || typeof object.sha !== 'string')
    return [`${tag}: GitHub returned no tag ref`];
  if (object.type !== 'tag')
    return [
      `${tag} is a lightweight tag, so it carries no signature; the owner tags with git tag -s`,
    ];
  return tagObjectFindings(
    await api(`repos/${repo}/git/tags/${object.sha}`),
    tag,
    commit,
  );
}

/** Reads one GitHub REST path (`repos/<owner>/<name>/...`) and returns its JSON. */
export type GhApi = (path: string) => Promise<unknown>;

/** The checks on GitHub's tag object: name, target commit and verified signature. */
export function tagObjectFindings(
  tagObject: unknown,
  tag: string,
  commit: string,
): string[] {
  if (!isRecord(tagObject)) return [`${tag}: GitHub returned no tag object`];
  const findings: string[] = [];
  if (tagObject.tag !== tag)
    findings.push(`${tag}: the tag object is named ${String(tagObject.tag)}`);
  const target = tagObject.object;
  if (!isRecord(target) || target.type !== 'commit' || target.sha !== commit)
    findings.push(`${tag} does not point at the checked-out commit ${commit}`);
  const verification = tagObject.verification;
  if (!isRecord(verification) || verification.verified !== true) {
    const reason = isRecord(verification)
      ? String(verification.reason)
      : 'no verification';
    findings.push(
      `${tag}: the signature is not verified by GitHub (${reason}); sign with a key registered on the tagger's account`,
    );
  }
  return findings;
}
