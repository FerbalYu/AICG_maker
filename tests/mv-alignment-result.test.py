import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from mv_alignment_result import normalize_alignment


def word(text, start, end):
    return {'text': text, 'start': start, 'end': end, 'probability': 0.5}


class AlignmentResultTests(unittest.TestCase):
    def test_s12_zero_word_keeps_original_sentence_and_supported_boundaries(self):
        text = "You were lookin' good"
        result = normalize_alignment([{'text': text, 'words': [word('You', 2.4, 2.4), word('were', 2.4, 2.54), word("lookin'", 2.54, 2.84), word('good', 2.84, 3.2)]}], [text])
        self.assertEqual(result['lines'], [{'text': text, 'start': 2.4, 'end': 3.2}])
        self.assertEqual(len(result['words']), 3)
        self.assertEqual(result['unaligned_words'], [{'text': 'You', 'line': text}])

    def test_s13_internal_zero_word_is_not_given_an_invented_duration(self):
        text = "We don't gotta try"
        result = normalize_alignment([{'text': text, 'words': [word('We', 7.22, 7.66), word("don't", 7.66, 8.16), word('gotta', 8.16, 8.16), word('try', 8.16, 8.5)]}], [text])
        self.assertEqual(result['lines'][0]['end'], 8.5)
        self.assertEqual([w['text'] for w in result['words']], ['We', "don't", 'try'])

    def test_whole_line_without_time_still_fails(self):
        with self.assertRaisesRegex(ValueError, '没有有效'):
            normalize_alignment([{'text': 'Missing line', 'words': [word('Missing', 2, 2), word('line', 2, 2)]}], ['Missing line'])

    def test_missing_sentence_still_fails(self):
        with self.assertRaisesRegex(ValueError, '缺句'):
            normalize_alignment([], ['Missing line'])

    def test_invalid_time_still_fails(self):
        for start, end in [(-1, 1), (3, 2), (float('nan'), 2)]:
            with self.assertRaisesRegex(ValueError, '无效时间'):
                normalize_alignment([{'text': 'Hello', 'words': [word('Hello', start, end)]}], ['Hello'])

    def test_text_mismatch_still_fails(self):
        with self.assertRaisesRegex(ValueError, '不一致'):
            normalize_alignment([{'text': 'Changed', 'words': [word('Changed', 1, 2)]}], ['Original'])


if __name__ == '__main__':
    unittest.main()
