"""Validate sentence timing without inventing durations for unaligned words."""
import math


def normalize_alignment(segments, expected):
    if len(segments) != len(expected):
        raise ValueError('歌词对齐缺句，原结果已保留')
    lines, words, unaligned = [], [], []
    for segment, text in zip(segments, expected):
        if segment['text'].strip() != text.strip():
            raise ValueError('歌词对齐返回的句子与原歌词不一致，原结果已保留')
        positive = []
        for word in segment['words']:
            start, end = word['start'], word['end']
            if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end < start:
                raise ValueError('歌词对齐返回无效时间，原结果已保留')
            if end == start:
                unaligned.append({'text': word['text'], 'line': text})
            else:
                positive.append(word)
        if not positive:
            raise ValueError(f'“{text}”没有有效的演唱时间，原结果已保留')
        lines.append({'text': text, 'start': min(w['start'] for w in positive), 'end': max(w['end'] for w in positive)})
        words.extend(positive)
    return {'lines': lines, 'words': words, 'unaligned_words': unaligned}
