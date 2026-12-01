#!/usr/bin/env python3
"""Scan and read existing Codex CLI and Claude Code projects & sessions on Linux."""

import argparse
import json
import os
import re
import sys
from datetime import datetime

MAX_SCAN_FILE_BYTES = 50 * 1024 * 1024
MAX_MESSAGE_CHARS = 50000
MAX_MESSAGES_PER_SESSION = 200
MAX_TOTAL_READ_BYTES = 1600 * 1024

UUID_RE = re.compile(r'([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})', re.I)

BOILERPLATE_PREFIXES = (
    '# AGENTS.md',
    '<environment_context>',
    '<permissions instructions>',
    '<INSTRUCTIONS>',
    '<user_instructions>',
    '<collaboration_mode>',
    '<local-command-caveat>',
)


def parse_ts(value, fallback_ms=0):
    if isinstance(value, (int, float)):
        return int(value * 1000) if value < 1e11 else int(value)
    if isinstance(value, str) and value.strip():
        try:
            return int(datetime.fromisoformat(value.strip().replace('Z', '+00:00')).timestamp() * 1000)
        except ValueError:
            pass
    return int(fallback_ms)


def clean_title(text, fallback):
    if not isinstance(text, str):
        return fallback
    for line in text.splitlines():
        s = re.sub(r'\s+', ' ', line).strip()
        if s:
            return s[:80]
    return fallback


def is_boilerplate(text):
    t = text.strip()
    if not t:
        return True
    for prefix in BOILERPLATE_PREFIXES:
        if t.startswith(prefix):
            return True
    if t.startswith('<command-name>') and '</command-name>' in t and len(t) < 300:
        return True
    return False


def is_safe_inside(target, root):
    try:
        real_root = os.path.realpath(root)
        real_target = os.path.realpath(target)
        return real_target == real_root or real_target.startswith(real_root + os.sep)
    except OSError:
        return False


def iter_jsonl(filename):
    with open(filename, 'rb') as fh:
        for raw in fh:
            if len(raw) > 4 * 1024 * 1024:
                continue
            try:
                obj = json.loads(raw.decode('utf-8', errors='replace'))
                if isinstance(obj, dict):
                    yield obj
            except ValueError:
                continue


def parse_codex_file(filename, include_messages=False):
    st = os.stat(filename)
    if st.st_size > MAX_SCAN_FILE_BYTES:
        return None
    session_id = ''
    cwd = ''
    created_at = int(st.st_mtime * 1000)
    updated_at = int(st.st_mtime * 1000)
    first_ts = None
    last_ts = None

    event_msgs = []
    response_msgs = []

    for row in iter_jsonl(filename):
        ts = parse_ts(row.get('timestamp'), 0)
        if ts:
            if first_ts is None:
                first_ts = ts
            last_ts = ts
        kind = row.get('type')
        payload = row.get('payload') if isinstance(row.get('payload'), dict) else {}

        if kind == 'session_meta':
            if not session_id and isinstance(payload.get('id'), str):
                session_id = payload['id'].strip()
            if not cwd and isinstance(payload.get('cwd'), str):
                cwd = payload['cwd'].strip()
            meta_ts = parse_ts(payload.get('timestamp'), 0)
            if meta_ts and first_ts is None:
                first_ts = meta_ts
        elif kind == 'turn_context':
            if not cwd and isinstance(payload.get('cwd'), str):
                cwd = payload['cwd'].strip()
        elif kind == 'event_msg' and payload.get('type') in ('user_message', 'agent_message'):
            role = 'user' if payload['type'] == 'user_message' else 'assistant'
            body = payload.get('message')
            if isinstance(body, str) and body.strip():
                event_msgs.append({'role': role, 'text': body.strip()[:MAX_MESSAGE_CHARS], 'at': ts or updated_at})
        elif kind == 'response_item' and payload.get('type') == 'message':
            role = payload.get('role')
            if role in ('user', 'assistant'):
                parts = payload.get('content')
                if isinstance(parts, list):
                    texts = [
                        p['text'] for p in parts
                        if isinstance(p, dict)
                        and p.get('type') in ('input_text', 'output_text', 'text')
                        and isinstance(p.get('text'), str)
                        and p['text'].strip()
                    ]
                    body = '\n\n'.join(texts).strip()
                elif isinstance(parts, str):
                    body = parts.strip()
                else:
                    body = ''
                if body and not (role == 'user' and is_boilerplate(body)):
                    response_msgs.append({'role': role, 'text': body[:MAX_MESSAGE_CHARS], 'at': ts or updated_at})

    if not session_id:
        m = UUID_RE.search(os.path.basename(filename))
        session_id = m.group(1) if m else os.path.splitext(os.path.basename(filename))[0]

    if not cwd or not cwd.startswith('/'):
        return None

    chosen = event_msgs if event_msgs else response_msgs
    deduped = []
    for item in chosen:
        if deduped and deduped[-1]['role'] == item['role'] and deduped[-1]['text'] == item['text']:
            continue
        deduped.append(item)

    if not deduped:
        return None

    first_user = next((m['text'] for m in deduped if m['role'] == 'user'), '')
    last_msg = deduped[-1]['text']
    created_at = first_ts or created_at
    updated_at = last_ts or updated_at

    result = {
        'engine': 'codex',
        'sessionId': session_id,
        'cwd': cwd,
        'filePath': filename,
        'title': clean_title(first_user, 'Codex 会话 ' + session_id[:8]),
        'preview': clean_title(last_msg, '')[:120],
        'messageCount': len(deduped),
        'createdAt': created_at,
        'updatedAt': updated_at,
    }
    if include_messages:
        truncated = len(deduped) > MAX_MESSAGES_PER_SESSION
        result['messages'] = deduped[-MAX_MESSAGES_PER_SESSION:]
        result['truncated'] = truncated
    return result


def parse_claude_file(filename, index_entry=None, include_messages=False):
    st = os.stat(filename)
    if st.st_size > MAX_SCAN_FILE_BYTES:
        return None
    base_name = os.path.splitext(os.path.basename(filename))[0]
    session_id = (index_entry or {}).get('sessionId') or base_name
    cwd = (index_entry or {}).get('projectPath') or ''
    summary = (index_entry or {}).get('summary') or ''
    created_at = parse_ts((index_entry or {}).get('created'), int(st.st_mtime * 1000))
    updated_at = parse_ts((index_entry or {}).get('modified'), int(st.st_mtime * 1000))
    first_ts = None
    last_ts = None

    messages = []
    msg_index_by_key = {}

    for row in iter_jsonl(filename):
        ts = parse_ts(row.get('timestamp'), 0)
        if ts:
            if first_ts is None:
                first_ts = ts
            last_ts = ts
        if not cwd and isinstance(row.get('cwd'), str) and row['cwd'].strip():
            cwd = row['cwd'].strip()
        if isinstance(row.get('sessionId'), str) and row['sessionId'].strip():
            session_id = row['sessionId'].strip()

        kind = row.get('type')
        if kind == 'summary' and isinstance(row.get('summary'), str) and row['summary'].strip():
            summary = row['summary'].strip()
            continue

        if row.get('isMeta') or row.get('isCompactSummary') or row.get('isSidechain') or row.get('parent_tool_use_id'):
            continue
        if kind not in ('user', 'assistant'):
            continue

        msg = row.get('message') if isinstance(row.get('message'), dict) else {}
        role = msg.get('role') or kind
        if role not in ('user', 'assistant'):
            continue

        content = msg.get('content')
        if isinstance(content, str):
            body = content.strip()
        elif isinstance(content, list):
            parts = [
                p['text'] for p in content
                if isinstance(p, dict) and p.get('type') == 'text' and isinstance(p.get('text'), str) and p['text'].strip()
            ]
            body = '\n\n'.join(parts).strip()
        else:
            body = ''

        if not body or (role == 'user' and is_boilerplate(body)):
            continue
        body = body[:MAX_MESSAGE_CHARS]

        msg_id = msg.get('id') or row.get('uuid')
        if msg_id:
            dedup_key = (role, str(msg_id))
            if dedup_key in msg_index_by_key:
                idx = msg_index_by_key[dedup_key]
                if len(body) >= len(messages[idx]['text']):
                    messages[idx]['text'] = body
                    messages[idx]['at'] = ts or messages[idx]['at']
                continue
            msg_index_by_key[dedup_key] = len(messages)

        if messages and messages[-1]['role'] == role and messages[-1]['text'] == body:
            continue
        messages.append({'role': role, 'text': body, 'at': ts or updated_at})

    if not cwd or not cwd.startswith('/'):
        return None
    if not messages:
        return None

    first_user = next((m['text'] for m in messages if m['role'] == 'user'), '')
    last_msg = messages[-1]['text']
    created_at = first_ts or created_at
    updated_at = last_ts or updated_at

    result = {
        'engine': 'claude',
        'sessionId': session_id,
        'cwd': cwd,
        'filePath': filename,
        'title': clean_title(summary or first_user, 'Claude 会话 ' + session_id[:8]),
        'preview': clean_title(last_msg, '')[:120],
        'messageCount': len(messages),
        'createdAt': created_at,
        'updatedAt': updated_at,
    }
    if include_messages:
        truncated = len(messages) > MAX_MESSAGES_PER_SESSION
        result['messages'] = messages[-MAX_MESSAGES_PER_SESSION:]
        result['truncated'] = truncated
    return result


def scan_codex(codex_home):
    sessions = []
    if not os.path.isdir(codex_home):
        return sessions
    roots = [os.path.join(codex_home, 'sessions'), os.path.join(codex_home, 'archived_sessions')]
    for base in roots:
        if not os.path.isdir(base) or os.path.islink(base):
            continue
        for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
            dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))]
            for name in filenames:
                if not name.endswith('.jsonl'):
                    continue
                full = os.path.join(dirpath, name)
                if os.path.islink(full):
                    continue
                try:
                    parsed = parse_codex_file(full, include_messages=False)
                    if parsed:
                        sessions.append(parsed)
                except OSError:
                    continue
    return sessions


def scan_claude(claude_dir):
    sessions = []
    projects_root = os.path.join(claude_dir, 'projects')
    if not os.path.isdir(projects_root) or os.path.islink(projects_root):
        return sessions
    try:
        entries = os.listdir(projects_root)
    except OSError:
        return sessions
    for entry in entries:
        proj_dir = os.path.join(projects_root, entry)
        if not os.path.isdir(proj_dir) or os.path.islink(proj_dir):
            continue
        index_map = {}
        index_file = os.path.join(proj_dir, 'sessions-index.json')
        if os.path.isfile(index_file) and not os.path.islink(index_file):
            try:
                with open(index_file, 'r', encoding='utf-8', errors='replace') as fh:
                    idx_data = json.load(fh)
                for item in idx_data.get('entries') or []:
                    if isinstance(item, dict) and item.get('sessionId') and not item.get('isSidechain'):
                        index_map[item['sessionId']] = item
            except (OSError, ValueError):
                pass
        try:
            files = os.listdir(proj_dir)
        except OSError:
            continue
        for name in files:
            if not name.endswith('.jsonl') or name.startswith('agent-'):
                continue
            full = os.path.join(proj_dir, name)
            if not os.path.isfile(full) or os.path.islink(full):
                continue
            sid = os.path.splitext(name)[0]
            try:
                parsed = parse_claude_file(full, index_entry=index_map.get(sid), include_messages=False)
                if parsed:
                    sessions.append(parsed)
            except OSError:
                continue
    return sessions


def do_scan(args):
    home = os.path.expanduser('~')
    codex_home = os.path.expanduser(args.codex_home or os.environ.get('CODEX_HOME') or '~/.codex')
    claude_dir = os.path.expanduser(args.claude_dir or os.environ.get('CLAUDE_CONFIG_DIR') or '~/.claude')
    engines = {e.strip().lower() for e in (args.engines or 'codex,claude').split(',') if e.strip()}

    sessions = []
    if 'codex' in engines:
        sessions.extend(scan_codex(codex_home))
    if 'claude' in engines:
        sessions.extend(scan_claude(claude_dir))

    sessions.sort(key=lambda item: item.get('updatedAt', 0), reverse=True)
    # Keep scan payload bounded
    sessions = sessions[:500]

    print(json.dumps({
        'home': home,
        'codexHome': codex_home,
        'claudeDir': claude_dir,
        'sessions': sessions,
    }, ensure_ascii=False))


def do_read(args):
    codex_home = os.path.expanduser(args.codex_home or os.environ.get('CODEX_HOME') or '~/.codex')
    claude_dir = os.path.expanduser(args.claude_dir or os.environ.get('CLAUDE_CONFIG_DIR') or '~/.claude')
    raw = sys.stdin.read(512 * 1024)
    items = json.loads(raw or '[]')
    output = {}
    total_bytes = 0

    for item in items:
        if not isinstance(item, dict):
            continue
        engine = item.get('engine')
        file_path = item.get('filePath')
        key = item.get('key') or f"{engine}:{item.get('sessionId', '')}"
        if engine not in ('codex', 'claude') or not isinstance(file_path, str):
            continue
        root = codex_home if engine == 'codex' else claude_dir
        if not os.path.isfile(file_path) or os.path.islink(file_path) or not is_safe_inside(file_path, root):
            continue
        try:
            parsed = parse_codex_file(file_path, include_messages=True) if engine == 'codex' else parse_claude_file(file_path, include_messages=True)
        except OSError:
            parsed = None
        if not parsed:
            continue
        entry = {
            'messages': parsed.get('messages', []),
            'truncated': bool(parsed.get('truncated')),
            'title': parsed.get('title', ''),
            'updatedAt': parsed.get('updatedAt', 0),
        }
        encoded_size = len(json.dumps(entry, ensure_ascii=False).encode('utf-8'))
        while total_bytes + encoded_size > MAX_TOTAL_READ_BYTES and len(entry['messages']) > 2:
            entry['messages'].pop(0)
            entry['truncated'] = True
            encoded_size = len(json.dumps(entry, ensure_ascii=False).encode('utf-8'))
        total_bytes += encoded_size
        output[key] = entry

    print(json.dumps({'sessions': output}, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='cmd', required=True)
    for name in ('scan', 'read'):
        p = sub.add_parser(name)
        p.add_argument('--engines', default='codex,claude')
        p.add_argument('--codex-home', default='')
        p.add_argument('--claude-dir', default='')
    args = parser.parse_args()
    if args.cmd == 'scan':
        do_scan(args)
    else:
        do_read(args)


if __name__ == '__main__':
    main()
