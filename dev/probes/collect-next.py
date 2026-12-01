"""Build next-message cases from real transcripts.

The compose corpus cannot measure candidate ranking: a completion returns one tail,
so `rankCandidates()` never runs on that path. This collector builds the case the
ranking actually sees — an empty composer at the end of a real conversation, where
the ground truth is the message the user typed next.

    python dev/probes/collect-next.py --cases 60 --out dev/probes/corpus/next.jsonl
"""

import argparse
import io
import json
import os
import sys

from importlib.machinery import SourceFileLoader

collect = SourceFileLoader('collect', os.path.join(os.path.dirname(__file__), 'collect-corpus.py')).load_module()

MIN_CHARS = 6
MAX_CHARS = 80
MIN_EVENTS = 8


def main():
    global MIN_CHARS, MAX_CHARS
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', default='dev/probes/corpus/next.jsonl')
    parser.add_argument('--cases', type=int, default=60)
    parser.add_argument('--per-session', type=int, default=2)
    parser.add_argument('--min-chars', type=int, default=MIN_CHARS)
    parser.add_argument('--max-chars', type=int, default=MAX_CHARS)
    parser.add_argument('--apply', action='store_true', help='use the flags above')
    args = parser.parse_args()

    if args.apply:
        MIN_CHARS, MAX_CHARS = args.min_chars, args.max_chars
    files = collect.session_files()
    cases = []
    for session_id, blob in sorted(files.items()):
        if len(cases) >= args.cases:
            break
        messages = collect.load_messages(blob)
        users = [index for index, item in enumerate(messages) if item['type'] == 'user/message']
        picked = 0
        # Newest first: a long conversation is the shape the product actually meets,
        # and the tail is where the tool results and the latest question live.
        for index in reversed(users):
            if picked >= args.per_session or len(cases) >= args.cases:
                break
            text = messages[index]['text']
            if not (MIN_CHARS <= len(text) <= MAX_CHARS):
                continue
            if text.startswith(('#', '-', '{', '[', '/')):
                continue
            cjk = sum(1 for ch in text if '\u4e00' <= ch <= '\u9fff')
            if cjk < len(text) * 0.3:
                continue
            if index < MIN_EVENTS:
                continue
            events = [{'type': item['type'], 'text': item['text']} for item in messages[:index]]
            cases.append({
                'id': 'next-%03d' % (len(cases) + 1),
                'at': messages[index].get('at'),
                'sessionId': session_id,
                'events': events,
                'expectedTail': text,
                'draft': '',
                'path': 'next',
            })
            picked += 1

    with io.open(args.out, 'w', encoding='utf-8', newline='\n') as handle:
        for case in cases:
            handle.write(json.dumps(case, ensure_ascii=False) + '\n')
    print('wrote %d next-message cases to %s' % (len(cases), args.out))
    if len(cases) < args.cases:
        print('only %d available' % len(cases))


if __name__ == '__main__':
    main()
