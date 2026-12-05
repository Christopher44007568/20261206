package formdraft

import "errors"

// ErrCheckpointNotFound 表示回退目标检查点不存在。
var ErrCheckpointNotFound = errors.New("checkpoint not found")
