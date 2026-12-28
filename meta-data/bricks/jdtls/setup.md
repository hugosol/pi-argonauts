# 配置 JDTLS

在 `config.toml` 中将 `features.brick.lsp.jdtls` 设为启动文件的完整路径。保存后重启服务。

将 [Eclipse JDT LS](https://github.com/eclipse-jdtls/eclipse.jdt.ls) 的[官方发行包](https://download.eclipse.org/jdtls/milestones/)解压到 `D:/tools/jdtls`。准备 JDK 21 或更高版本和 Python 3。一次只启动一个实例时，可以直接填 `D:/tools/jdtls/bin/jdtls.bat`。

并行打开同名项目时，默认启动器可能争用同一工作区锁。`D:/tools/lsp/jdtls.cmd` 是自建入口，不在发行包里。要为每个进程分配独立的临时工作区，在 `D:/tools/lsp` 下保存以下两个文件。确认存在 `D:/tools/jdtls/bin/jdtls.py`。

`jdtls.cmd`

```bat
@echo off
python -B "%~dp0launch-jdtls.py" %*
```

`launch-jdtls.py`

```python
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'jdtls' / 'bin'))
import jdtls

with TemporaryDirectory(prefix='jdtls-') as root:
    jdtls.main(['-data', str(Path(root) / 'workspace'),
                '-configuration', str(Path(root) / 'config'), *sys.argv[1:]])
```
