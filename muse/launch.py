"""Run only the local Paseo provider with persistent, lazy cloud threads."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "adapter" / "src"))
from museai_acp import cli

if __name__ == "__main__":
    config = cli.load_config()
    config.keep_threads = True
    config.warm_pool_size = 0
    cli.configure_logging(config.log_level)
    raise SystemExit(cli.cmd_serve(config))
