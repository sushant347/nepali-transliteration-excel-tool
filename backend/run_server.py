import os
import sys
from django.core.management import execute_from_command_line


def _ensure_standard_streams():
    """Guard against None stdio streams in windowed PyInstaller builds."""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


if __name__ == "__main__":
    _ensure_standard_streams()
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    host_port = os.environ.get("LIPIAI_BIND", "127.0.0.1:8000")
    # Run the server without autoreload to work safely inside a compiled executable
    execute_from_command_line(["manage.py", "runserver", host_port, "--noreload"])
