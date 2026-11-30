"""Add "what the user kept typing" cases to the corpus.

The adopted cases are exact but rare: a capture only replays when the user sent the
suggestion verbatim. This pass takes real messages from the same transcripts instead —
the transcript is genuine, the cut point is ours — so the reference is "what the user
actually wrote next", which is weaker ground truth but covers ordinary turns.

    python dev/probes/collect-corpus.py --out dev/probes/corpus/production.jsonl --truncated 12
"""

import argparse
import io
import json
import os
import sys

import zstandard as zstd

from importlib.machinery import SourceFileLoader

collect = SourceFileLoader('collect', os.path.join(os.path.dirname(__file__), 'collect-corpus.py')).load_module()

MIN_CHARS = 24
MAX_CHARS = 300
MAX_CASES = 12
KEEP_TAIL = 0.45        # the draft keeps this much; the rest is what the user went on to type


def cut_point(text, keep):
    """Snap the cut to a boundary a person could plausibly stop typing at."""
    target = max(1, int(len(text) * keep))
    for index in range(target, max(1, target - 12), -1):
        if text[index - 1] in '，。；：、！？,.!?;: \n':
            return index
    for index in range(target, min(len(text) - 1, target + 12)):
        if text[index] in '，。；：、！？,.!?;: \n':
            return index
    return target


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', default='dev/probes/corpus/production.jsonl')
    parser.add_argument('--append', action='store_true')
    parser.add_argument('--truncated', type=int, default=MAX_CASES)
    args = parser.parse_args()

    files = collect.session_files()
    cases = []
    for session_id, blob in sorted(files.items()):
        if len(cases) >= args.truncated:
            break
        messages = collect.load_messages(blob)
        users = [index for index, item in enumerate(messages) if item['type'] == 'user/message']
        picked = 0
        for index in reversed(users):
            if picked >= args.truncated or len(cases) >= args.truncated:
                break
            text = messages[index]['text']
            if not (MIN_CHARS <= len(text) <= MAX_CHARS):
                continue
            # Skip agent/system templates and other-English turns: this corpus is about
            # people typing to the assistant, so the message has to look like a person.
            cjk = sum(1 for char in text if '\u4e00' <= char <= '\u9fff')
            if cjk / max(1, len(text)) < 0.3:
                continue
            if text.lstrip().startswith(('#', '-', '*', '{', '[')):
                continue
            cut = cut_point(text, 1 - KEEP_TAIL)
            if cut < 4 or len(text) - cut < 4:
                continue
            before = messages[max(0, index - collect.MAX_EVENTS):index]
            if len(before) < 2:
                continue
            cases.append({
                'id': '%s-t%d' % (session_id[:18], index),
                'at': None,
                'sessionId': session_id,
                'path': 'truncated',
                'draft': text[:cut][-collect.MAX_DRAFT:],
                'expectedTail': text[cut:],
                'events': [{'type': item['type'], 'text': item['text'][:collect.MAX_TEXT]} for item in before],
            })
            picked += 1

    mode = 'a' if args.append else 'w'
    with io.open(args.out, mode, encoding='utf-8', newline='\n') as handle:
        for case in cases:
            handle.write(json.dumps(case, ensure_ascii=False) + '\n')
    print('wrote %d truncated cases to %s' % (len(cases), args.out))
    for case in cases[:3]:
        print('  %-22s draft=%r -> %r' % (case['id'], case['draft'][-20:], case['expectedTail'][:20]))


if __name__ == '__main__':
    sys.exit(main())
