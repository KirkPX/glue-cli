import { describe, expect, it } from 'vitest';
import { addressedNames, assertAddressedTagged, type Member } from '../src/cli/addressed-names.js';

const people: Member[] = [
  { id: 'usr_sam', name: 'Sam Lee' },
  { id: 'usr_alex', name: 'Alex Kim' },
  { id: 'usr_jo1', name: 'Jo Park' },
  { id: 'usr_jo2', name: 'Jo Ruiz' },
];
const search = async (match: string) =>
  people.filter((p) => p.name.toLowerCase().includes(match.toLowerCase()));

describe('addressedNames', () => {
  it('reads a greeting with two names, and a name that opens a question', () => {
    const text = 'Hey Sam and Alex, this thread is for the stock alerts.\n\nSam\'s list had two.\n\nAlex, would you review each one?';
    expect(addressedNames(text)).toEqual(['Sam', 'Alex']);
  });

  it('ignores names already written as tag links', () => {
    const text = 'Hey [Sam Lee](glue:usr_sam) and [Alex Kim](glue:usr_alex), this is the thread.\n[Alex Kim](glue:usr_alex), would you review it?';
    expect(addressedNames(text)).toEqual([]);
  });

  it('reads a full name, a list, and thanks', () => {
    expect(addressedNames('Hi Sam Lee, Alex and Jo, quick one.')).toEqual(['Sam Lee', 'Alex', 'Jo']);
    expect(addressedNames('Thanks, Alex.')).toEqual(['Alex']);
  });

  it('leaves greetings to a group, and names used in passing', () => {
    expect(addressedNames('Hi all, the report is out.')).toEqual([]);
    expect(addressedNames('Sam found the problem, and Alex fixed it.')).toEqual([]);
  });

  it('skips code and links', () => {
    expect(addressedNames('Run `Sam, go` and see https://x.invalid/Alex, ok')).toEqual([]);
  });
});

describe('assertAddressedTagged', () => {
  it('refuses a greeting by plain name and gives the tag to use', async () => {
    await expect(assertAddressedTagged('Hey Sam and Alex, here it is.', search)).rejects.toThrow(/Sam and Alex/);
    await expect(assertAddressedTagged('Hey Sam and Alex, here it is.', search)).rejects.toMatchObject({
      hint: expect.stringContaining('[Sam Lee](glue:usr_sam)'),
    });
  });

  it('passes a tagged message, and words that are not anyone\'s name', async () => {
    await expect(assertAddressedTagged('Hey [Sam Lee](glue:usr_sam), here it is.', search)).resolves.toBeUndefined();
    await expect(assertAddressedTagged('However, the totals match. Also, the file is late.', search)).resolves.toBeUndefined();
  });

  it('lists every member when a first name is shared', async () => {
    await expect(assertAddressedTagged('Jo, can you check?', search)).rejects.toMatchObject({
      hint: expect.stringContaining('one of: [Jo Park](glue:usr_jo1), [Jo Ruiz](glue:usr_jo2)'),
    });
  });

  it('falls back to the first word when a greeting runs into a capital', async () => {
    await expect(assertAddressedTagged('Hey Sam Can you look?', search)).rejects.toThrow(/Sam/);
  });
});
