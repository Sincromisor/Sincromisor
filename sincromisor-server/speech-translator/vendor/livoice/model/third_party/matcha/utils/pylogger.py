import functools
import logging

import torch


def rank_zero_only(fn):
    """Only call `fn` on the global rank 0 process.

    本仓库对上游的修改：上游从 `lightning.pytorch.utilities` 导入 `rank_zero_only`。这里改为等价的
    本地实现，使推理路径不需要安装 pytorch-lightning（及其依赖 torchmetrics / rich / matplotlib）。
    区别仅在「如何得知进程编号」：上游依赖 Lightning 在初始化分布式时写入的模块级变量；
    这里直接读取 torch.distributed（未初始化分布式时视为 0 号进程）。
    """

    @functools.wraps(fn)
    def wrapped_fn(*args, **kwargs):
        if torch.distributed.is_available() and torch.distributed.is_initialized():
            if torch.distributed.get_rank() != 0:
                return None
        return fn(*args, **kwargs)

    return wrapped_fn


def get_pylogger(name: str = __name__) -> logging.Logger:
    """Initializes a multi-GPU-friendly python command line logger.

    :param name: The name of the logger, defaults to ``__name__``.

    :return: A logger object.
    """
    logger = logging.getLogger(name)

    # this ensures all logging levels get marked with the rank zero decorator
    # otherwise logs would get multiplied for each GPU process in multi-GPU setup
    logging_levels = ("debug", "info", "warning", "error", "exception", "fatal", "critical")
    for level in logging_levels:
        setattr(logger, level, rank_zero_only(getattr(logger, level)))

    return logger
