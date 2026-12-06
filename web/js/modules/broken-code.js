// This module is intentionally faulty: it throws while being evaluated, so
// dynamic import() rejects with a tagged code fault. The classifier must map
// this to the `code` kind (not resource/network and not version).
const fault = new Error('CODE_FAULT: 延迟阅读模块求值时抛出异常（broken-code.js）');
fault.name = 'CodeEvaluationFault';
fault.code = 'CODE_MODULE_EVAL_THREW';
fault.moduleEval = true;
throw fault;
