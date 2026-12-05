"""asr_worker: CUDA/CPU selection, threads, lazy tiny load (mocked ctranslate2/WhisperModel)."""
import importlib.util
import os
from pathlib import Path
import sys
import types
import unittest

spec = importlib.util.spec_from_file_location('asr', Path(__file__).resolve().parents[2] / 'src' / 'workers' / 'asr_worker.py')
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


def fake_ct2(count=None, exc=None):
    m = types.ModuleType('ctranslate2')

    def get_cuda_device_count():
        if exc:
            raise exc
        return count

    m.get_cuda_device_count = get_cuda_device_count
    return m


class FakeModel:
    calls = []
    fail_cuda = False
    fail_names = ()

    def __init__(self, name, **kw):
        FakeModel.calls.append((name, kw))
        if name in FakeModel.fail_names:
            raise RuntimeError('missing model ' + name)
        self.name, self.kw = name, kw

    def transcribe(self, *a, **kw):
        if self.kw.get('device') == 'cuda' and FakeModel.fail_cuda:
            raise RuntimeError('cublas64_12.dll not found')
        return iter(()), types.SimpleNamespace(language='en')


class Base(unittest.TestCase):
    def setUp(self):
        self._ct2 = sys.modules.get('ctranslate2')
        FakeModel.calls = []
        FakeModel.fail_cuda = False
        FakeModel.fail_names = ()
        worker._WhisperModel = FakeModel
        worker._DEVICE, worker._COMPUTE = 'cpu', 'int8'
        worker._TINY_FAILED = False

    def tearDown(self):
        if self._ct2 is None:
            sys.modules.pop('ctranslate2', None)
        else:
            sys.modules['ctranslate2'] = self._ct2
        worker._DEVICE, worker._COMPUTE = 'cpu', 'int8'
        worker._TINY_FAILED = False


class PickDeviceTests(Base):
    def test_cuda_when_device_present(self):
        sys.modules['ctranslate2'] = fake_ct2(1)
        self.assertEqual(worker.pick_device(), ('cuda', 'float16'))

    def test_cpu_when_no_cuda(self):
        sys.modules['ctranslate2'] = fake_ct2(0)
        self.assertEqual(worker.pick_device(), ('cpu', 'int8'))

    def test_cpu_when_ctranslate2_raises(self):
        sys.modules['ctranslate2'] = fake_ct2(exc=RuntimeError('driver'))
        self.assertEqual(worker.pick_device(), ('cpu', 'int8'))

    def test_physical_cores_in_range(self):
        n = worker.physical_cores()
        self.assertGreaterEqual(n, 1)
        self.assertLessEqual(n, os.cpu_count() or n)
        self.assertEqual(worker.TINY_THREADS, min(2, worker.CPU_THREADS))


class LoadModelTests(Base):
    def test_cpu_load_uses_int8_and_threads(self):
        worker.load_model('small', 6)
        self.assertEqual(FakeModel.calls, [('small', {'device': 'cpu', 'compute_type': 'int8', 'cpu_threads': 6})])

    def test_cuda_failure_falls_back_to_cpu(self):
        worker._DEVICE, worker._COMPUTE = 'cuda', 'float16'
        FakeModel.fail_cuda = True
        m = worker.load_model('small')
        self.assertEqual(m.kw, {'device': 'cpu', 'compute_type': 'int8', 'cpu_threads': worker.CPU_THREADS})
        self.assertEqual((worker._DEVICE, worker._COMPUTE), ('cpu', 'int8'))
        self.assertEqual(FakeModel.calls[0], ('small', {'device': 'cuda', 'compute_type': 'float16'}))

    def test_cuda_smoke_ok_keeps_cuda(self):
        worker._DEVICE, worker._COMPUTE = 'cuda', 'float16'
        m = worker.load_model('small')
        self.assertEqual(m.kw, {'device': 'cuda', 'compute_type': 'float16'})
        self.assertEqual(worker._DEVICE, 'cuda')
        self.assertEqual(len(FakeModel.calls), 1)


class DetForTests(Base):
    def test_no_det_does_not_load(self):
        models = {'small': object()}
        self.assertIsNone(worker.det_for(models, False))
        self.assertEqual(FakeModel.calls, [])
        self.assertNotIn('tiny', models)

    def test_det_loads_tiny_once(self):
        models = {'small': object()}
        a = worker.det_for(models, True)
        b = worker.det_for(models, True)
        self.assertIs(a, b)
        self.assertEqual(FakeModel.calls, [('tiny', {'device': 'cpu', 'compute_type': 'int8', 'cpu_threads': worker.TINY_THREADS})])

    def test_tiny_failure_not_retried(self):
        FakeModel.fail_names = ('tiny',)
        models = {}
        self.assertIsNone(worker.det_for(models, True))
        self.assertIsNone(worker.det_for(models, True))
        self.assertEqual(len(FakeModel.calls), 1)
        self.assertTrue(worker._TINY_FAILED)


if __name__ == '__main__':
    unittest.main()
