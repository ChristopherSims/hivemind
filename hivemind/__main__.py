"""Entry point for `python -m hivemind ...`.

docs/endpoints.md tells operators to run the service this way, and it did not work: the
package had no `__main__`, so the documented command failed with "cannot be directly
executed". The console script and this entry point now share one implementation.
"""
from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
