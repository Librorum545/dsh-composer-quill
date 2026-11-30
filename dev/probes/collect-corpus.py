"""Build a regression corpus from what production actually produced.

Two sources, both from this machine:

  * `~/.dsh/composer-quill.log` — the plugin's own JSONL diagnostics. Lines with
    `"event":"capture"` carry the suggestion's tail (60 characters), the draft
    fingerprint and the path that produced it; `"event":"accepted"` records an
    adoption.
  * `~/.dsh/sessions/<workspace>/session-*/session.v4.jsonl.zstd` — the real
    transcripts (zstd, one frame per append, so it must be read across frames).

A case is only kept when the plugin's own evidence can be checked: the user message
that follows a capture must *end with the captured tail*, and the part in front of
the tail must hash to the recorded `draftHash`. Anything that does not add up is
dropped and counted — a corpus that silently mixes up drafts is worse than a small
one.

Requires `zstandard` (`pip install zstandard`); Node's zstd decoder stops at the
first frame, which is why this is Python.

    python dev/probes/collect-corpus.py [--out dev/probes/corpus/production.jsonl]
"""

import argparse
import io
import json
import os
import pathlib
import sys

import zstandard as zstd

HOME = pathlib.Path(os.path.expanduser('~'))
LOG_FILES = [HOME / '.dsh' / 'composer-quill.log', HOME / '.dsh' / 'composer-quill.log.1']
SESSIONS = HOME / '.dsh' / 'sessions'
MAX_EVENTS = 8          # how much transcript the replayer gets
MAX_DRAFT = 400         # a draft longer than this is trimmed from the front
MAX_TEXT = 1200         # per message, in the corpus file


def fnv1a32(text):
    """The same fingerprint the plugin writes: FNV-1a over UTF-16 code units."""
    value = 0x811C9DC5
    for unit in text.encode('utf-16-le').decode('utf-16-le'):
        code = ord(unit)
        value ^= code & 0xFFFF
        value = (value * 0x01000193) & 0xFFFFFFFF
    return value


def to36(value):
    digits = '0123456789abcdefghijklmnopqrstuvwxyz'
    if value == 0:
        return '0'
    out = []
    while value:
        value, rem = divmod(value, 36)
        out.append(digits[rem])
    return ''.join(reversed(out))


def draft_fingerprint(draft):
    # JS counts UTF-16 code units, so astral characters count twice.
    units = len(draft.encode('utf-16-le')) // 2
    return '%s.%s' % (to36(units), to36(fnv1a32(draft)))


def text_of(content):
    if not isinstance(content, list):
        return ''
    parts = []
    for block in content:
        if isinstance(block, dict) and block.get('type') == 'text' and isinstance(block.get('text'), str):
            parts.append(block['text'])
    return '\n'.join(parts).strip()


def read_captures():
    seen = []
    for path in LOG_FILES:
        if not path.exists():
            continue
        with io.open(path, encoding='utf-8', errors='replace') as handle:
            for line in handle:
                line = line.strip()
                if '"capture"' not in line and '"accepted"' not in line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if row.get('event') in ('capture', 'accepted'):
                    seen.append(row)
    kept = {}
    for row in seen:
        key = (row.get('sessionId'), row.get('draftHash'))
        if row.get('event') == 'capture':
            kept.setdefault(key, row)
    return kept, seen


def session_files():
    index = {}
    if not SESSIONS.exists():
        return index
    for directory in SESSIONS.iterdir():
        if not directory.is_dir():
            continue
        for session in directory.iterdir():
            blob = session / 'session.v4.jsonl.zstd'
            if blob.exists():
                index[session.name] = blob
    return index


def load_messages(blob):
    messages = []
    decoder = zstd.ZstdDecompressor()
    with open(blob, 'rb') as handle:
        reader = decoder.stream_reader(handle, read_across_frames=True)
        for raw in io.TextIOWrapper(reader, encoding='utf-8', errors='replace', newline='\n'):
            raw = raw.strip()
            if not raw or '"user/message"' not in raw and '"assistant/message"' not in raw:
                continue
            try:
                event = json.loads(raw)
            except ValueError:
                continue
            kind = event.get('type')
            if kind not in ('user/message', 'assistant/message'):
                continue
            data = event.get('data') or {}
            content = (data.get('message') or {}).get('content') or data.get('content')
            text = text_of(content)
            if text == '':
                continue
            messages.append({'type': kind, 'time': event.get('time') or 0, 'text': text})
    messages.sort(key=lambda item: item['time'])
    return messages


def iso_to_ms(value):
    from datetime import datetime, timezone
    try:
        return int(datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc).timestamp() * 1000)
    except ValueError:
        return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', default='dev/probes/corpus/production.jsonl')
    args = parser.parse_args()

    captures, everything = read_captures()
    files = session_files()
    stats = {'captures': len(captures), 'accepted': sum(1 for row in everything if row.get('event') == 'accepted'),
             'no_session': 0, 'no_followup': 0, 'tail_mismatch': 0, 'hash_mismatch': 0, 'kept': 0}
    cases = []

    by_session = {}
    for (session_id, _hash), row in captures.items():
        if not session_id or session_id.startswith('probe-'):
            continue
        by_session.setdefault(session_id, []).append(row)

    for session_id, rows in by_session.items():
        blob = files.get(session_id)
        if blob is None:
            stats['no_session'] += len(rows)
            continue
        messages = load_messages(blob)
        for row in rows:
            when = iso_to_ms(row.get('at', ''))
            tail = row.get('tail') or ''
            if tail == '':
                continue
            follow = next((item for item in messages if item['type'] == 'user/message' and item['time'] >= when), None)
            if follow is None:
                stats['no_followup'] += 1
                continue
            text = follow['text']
            if not text.endswith(tail):
                stats['tail_mismatch'] += 1
                continue
            draft = text[: len(text) - len(tail)]
            if draft_fingerprint(draft) != row.get('draftHash'):
                stats['hash_mismatch'] += 1
                continue
            before = [item for item in messages if item['time'] < follow['time']][-MAX_EVENTS:]
            cases.append({
                'id': '%s-%s' % (session_id[:18], row.get('draftHash')),
                'at': row.get('at'),
                'sessionId': session_id,
                'path': row.get('path'),
                'draft': draft[-MAX_DRAFT:],
                'expectedTail': tail,
                'events': [{'type': item['type'], 'text': item['text'][:MAX_TEXT]} for item in before],
            })
            stats['kept'] += 1

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with io.open(args.out, 'w', encoding='utf-8', newline='\n') as handle:
        for case in cases:
            handle.write(json.dumps(case, ensure_ascii=False) + '\n')

    print(json.dumps(stats, ensure_ascii=False))
    print('wrote %s (%d cases)' % (args.out, len(cases)))
    for case in cases[:5]:
        print('  %-22s draft=%r tail=%r' % (case['id'], case['draft'][-24:], case['expectedTail'][:24]))


if __name__ == '__main__':
    sys.exit(main())
