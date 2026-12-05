"""Compatibility entry point; implementation is only in __main__."""
from .__main__ import main

if __name__ == "__main__":
    raise SystemExit(main())
