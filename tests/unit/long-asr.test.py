"""Regression for late segments: fake decoder, no model download or audio I/O."""
import importlib.util
from pathlib import Path
import types
import unittest
import numpy as np

spec = importlib.util.spec_from_file_location('asr', Path(__file__).resolve().parents[2] / 'src' / 'workers' / 'asr_worker.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class Model:
    def __init__(self, fail=False):
        self.fail = fail

    def transcribe(self, *args, **kwargs):
        def segments():
            yield types.SimpleNamespace(text='Phần đầu.', avg_logprob=-0.2)
            if self.fail:
                raise RuntimeError('decoder failed')
            yield types.SimpleNamespace(text='Không bỏ phần cuối 42.', avg_logprob=-0.3)

        return segments(), types.SimpleNamespace(language='vi')


class LongDecodeTests(unittest.TestCase):
    def test_expired_retry_budget_does_not_drop_tail(self):
        text, _, _, truncated = worker.run(Model(), np.ones(16000, dtype=np.float32), 'vi', deadline=0)
        self.assertEqual(text, 'Phần đầu. Không bỏ phần cuối 42.')
        self.assertFalse(truncated)

    def test_decoder_failure_cannot_return_successful_prefix(self):
        with self.assertRaisesRegex(RuntimeError, 'decoder failed'):
            worker.run(Model(True), np.ones(16000, dtype=np.float32), 'vi', deadline=0)


if __name__ == '__main__':
    unittest.main()
