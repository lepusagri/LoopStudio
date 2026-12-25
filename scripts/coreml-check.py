"""Finds the operations CoreML computes wrongly in an ONNX model (runs on a Mac).

Compares the whole model and then every distinct operation, with its real inputs, between the
processor and CoreML (ML Program). Needs onnx, onnxruntime and numpy.
"""
import argparse
import collections
import os
from pathlib import Path
import tempfile
import time

import numpy as np
import onnx
from onnx import helper
import onnxruntime as ort

parser = argparse.ArgumentParser()
parser.add_argument("model")
parser.add_argument("--provider", default="CoreMLExecutionProvider")
parser.add_argument("--full", action="store_true", help="also run the whole model")
args = parser.parse_args()
print("onnxruntime", ort.__version__, ort.get_available_providers(), flush=True)
WORK = Path(tempfile.mkdtemp())


def session(model, units=None, level=ort.GraphOptimizationLevel.ORT_ENABLE_ALL, save=None):
    options = ort.SessionOptions()
    options.graph_optimization_level = level
    options.log_severity_level = 3
    options.intra_op_num_threads = os.cpu_count()
    if save:
        options.optimized_model_filepath = str(save)
    providers = ["CPUExecutionProvider"]
    if units:
        settings = {"ModelFormat": "MLProgram", "MLComputeUnits": units, "RequireStaticInputShapes": "1"}
        providers = [(args.provider, settings if args.provider.startswith("CoreML") else {})] + providers
    return ort.InferenceSession(model, options, providers=providers)


def agreement(reference, value):
    reference, value = reference.astype(np.float64), value.astype(np.float64)
    signal = np.sum(reference**2)
    difference = np.sum((reference - value) ** 2)
    if not np.isfinite(difference):
        return float("-inf")
    return 200.0 if difference == 0 else float(10 * np.log10(max(signal, 1e-30) / difference))


rng = np.random.default_rng(1)
time_axis = np.arange(343980) / 44100
tones = sum(np.sin(2 * np.pi * f * time_axis) * np.exp(-3 * (time_axis % 0.5)) for f in (55, 110, 220, 330, 440, 880))
noise = rng.standard_normal(time_axis.size) * np.exp(-20 * ((time_axis + 0.25) % 0.5))
mix = np.stack([0.08 * tones + 0.1 * noise, 0.07 * tones + 0.1 * noise]).astype(np.float32)[None]

basic = WORK / "basic.onnx"
session(args.model, level=ort.GraphOptimizationLevel.ORT_ENABLE_BASIC, save=basic)
if args.full:
    expected = session(args.model).run(None, {"mix": mix})[0]
    for units in ("CPUOnly", "ALL"):
        started = time.time()
        current = session(args.model, units)
        loaded = time.time()
        for _ in range(2):
            begin = time.time()
            result = current.run(None, {"mix": mix})[0]
        print(f"FULL {units}: {agreement(expected, result):.1f} dB, load {loaded - started:.1f} s, run {time.time() - begin:.2f} s", flush=True)
        del current

model = onnx.load(basic)
graph = model.graph
constants = {i.name: i for i in graph.initializer}
shapes = {v.name: v for v in list(graph.value_info) + list(graph.input) + list(graph.output)}
print("operations", collections.Counter(n.op_type for n in graph.node), flush=True)


def signature(node):
    parts = [node.op_type, *sorted(str(a) for a in node.attribute)]
    for name in node.input:
        if name in constants:
            # Small constants (axes, exponents, positions) change the meaning, weights do not.
            tensor = constants[name]
            small = np.prod(tensor.dims, dtype=int) <= 16
            parts.append(str(onnx.numpy_helper.to_array(tensor).tolist() if small else list(tensor.dims)))
        elif name in shapes:
            parts.append(str([d.dim_value or d.dim_param for d in shapes[name].type.tensor_type.shape.dim]))
    return "|".join(parts)


nodes = {}
for node in graph.node:
    if node.op_type not in ("Constant", "Shape"):
        nodes.setdefault(signature(node), node)
nodes = list(nodes.values())
print(len(nodes), "distinct operations", flush=True)
summary = []
for first in range(0, len(nodes), 16):
    group = nodes[first : first + 16]
    wanted = {n for node in group for n in node.input if n and n not in constants}
    probe = onnx.ModelProto()
    probe.CopyFrom(model)
    del probe.graph.output[:]
    probe.graph.output.extend(onnx.ValueInfoProto(name=n) for n in sorted(wanted) if n != "mix")
    onnx.save(probe, WORK / "probe.onnx")
    current = session(str(WORK / "probe.onnx"), level=ort.GraphOptimizationLevel.ORT_DISABLE_ALL)
    values = dict(zip([o.name for o in current.get_outputs()], current.run(None, {"mix": mix})))
    values["mix"] = mix
    del current, probe
    for node in group:
        inputs = [n for n in dict.fromkeys(node.input) if n and n not in constants]
        infos = [helper.make_tensor_value_info(n, helper.np_dtype_to_tensor_dtype(values[n].dtype), values[n].shape) for n in inputs]
        weights = [constants[n] for n in dict.fromkeys(node.input) if n in constants]
        single = helper.make_model(
            helper.make_graph([node], "single", infos, [onnx.ValueInfoProto(name=o) for o in node.output if o], weights),
            opset_imports=model.opset_import, ir_version=model.ir_version,
        )
        try:
            single = onnx.shape_inference.infer_shapes(single)
            data = single.SerializeToString()
            feed = {n: values[n] for n in inputs}
            expected = session(data).run(None, feed)
            result = session(data, "CPUOnly").run(None, feed)
            quality = min(agreement(a, b) for a, b in zip(expected, result))
        except Exception as error:
            quality = float("nan")
            print("ERROR", node.op_type, node.name, str(error)[:300], flush=True)
        summary.append((quality, node))
        if not quality > 60:
            attributes = {a.name: helper.get_attribute_value(a) for a in node.attribute}
            described = [list(values[n].shape) if n in values else ("const", list(constants[n].dims)) for n in node.input if n]
            print(f"BAD {quality:.1f} dB {node.op_type} {node.name} {attributes} {described}", flush=True)
worst = collections.defaultdict(lambda: 200.0)
for quality, node in summary:
    worst[node.op_type] = min(worst[node.op_type], quality)
print("lowest agreement per operation:", {k: round(v, 1) for k, v in sorted(worst.items(), key=lambda i: i[1])})
