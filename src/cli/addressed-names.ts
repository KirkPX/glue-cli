import { UsageError } from '../errors.js';

// A message that speaks to a person must tag them. A plain name posts as ordinary text, and
// that person gets no notice. The CLI never changes a message's text, so it refuses the text
// and names each person to tag instead.
//
// A person is spoken to when the message greets them ("Hey Sam and Alex,") or a sentence opens
// with their name and a comma ("Alex, would you…"). A name used any other way ("Sam's list")
// is left alone. A candidate counts only when a workspace member has that first or full name,
// so "Hi all", "Thanks," and "However," pass.

const GREETING = /^(?:hey|hi|hello|dear|morning|good (?:morning|afternoon|evening)|thanks|thank you)\b/i;
const NAME = /^[A-Z][a-zA-Z'’-]+$/;
const JOINER = /^(?:and|&)$/i;

/** Remove tag links, other links and code, so a tagged name is not read again. */
function strip(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');
}

/** The names after a greeting: "Sam and Alex", "Sam Lee, Alex and Jo". Stops at the first other word. */
function namesAfterGreeting(rest: string): string[] {
  const tokens = rest.match(/[A-Za-z'’-]+|[,&]/g) ?? [];
  const names: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length) names.push(current.join(' '));
    current = [];
  };
  for (const token of tokens) {
    if (token === ',' || JOINER.test(token)) {
      flush();
      continue;
    }
    if (!NAME.test(token) || current.length === 2) break;
    current.push(token);
  }
  flush();
  return names;
}

/** Each name the text speaks to without a tag link, in the order it appears. */
export function addressedNames(text: string): string[] {
  const found: string[] = [];
  for (const line of strip(text).split('\n')) {
    const trimmed = line.trim();
    const greeting = trimmed.match(GREETING);
    if (greeting) found.push(...namesAfterGreeting(trimmed.slice(greeting[0].length)));
    // A sentence that opens with a name, or names joined by "and", then a comma.
    const vocative = /(?:^|[.!?]\s+)([A-Z][a-zA-Z'’-]+(?:\s+(?:and|&)\s+[A-Z][a-zA-Z'’-]+)*),\s/g;
    for (const m of trimmed.matchAll(vocative)) {
      if (!GREETING.test(m[1])) found.push(...m[1].split(/\s+(?:and|&)\s+/));
    }
  }
  return [...new Set(found)];
}

export interface Member {
  id: string;
  name: string;
}

export type MemberSearch = (match: string) => Promise<Member[]>;

/** Refuse a message that speaks to a workspace member by plain name. */
export async function assertAddressedTagged(text: string, search: MemberSearch): Promise<void> {
  const untagged: Array<{ said: string; members: Member[] }> = [];
  const matching = async (name: string) =>
    (await search(name)).filter((m) => m.name === name || m.name.split(/\s+/)[0] === name);
  for (let said of addressedNames(text)) {
    let members = await matching(said);
    // "Hey Sam Can you…" reads as one two-word name. Try the first word on its own.
    if (!members.length && said.includes(' ')) {
      said = said.split(' ')[0];
      members = await matching(said);
    }
    if (members.length) untagged.push({ said, members });
  }
  if (!untagged.length) return;
  const lines = untagged.map(({ said, members }) =>
    members.length === 1
      ? `  ${said}  →  [${members[0].name}](glue:${members[0].id})`
      : `  ${said}  →  one of: ${members.map((m) => `[${m.name}](glue:${m.id})`).join(', ')}`,
  );
  throw new UsageError(
    `The message speaks to ${untagged.map((u) => u.said).join(' and ')} by plain name, so nobody gets a notice.`,
    `Write each name as a tag link and send again:\n${lines.join('\n')}`,
  );
}

/** The member search the check uses, from a signed-in client. */
export const memberSearch = (client: { searchMembers(match: string): Promise<any> }): MemberSearch =>
  async (match) => ((await client.searchMembers(match))?.edges ?? []).map((e: any) => ({ id: e.node.id, name: e.node.name }));
