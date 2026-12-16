"""Offline source contract for the retired entry point; never execute deploy."""
import ast
from pathlib import Path

root = Path(__file__).resolve().parents[3]
tree = ast.parse((root / "deploy.py").read_text())
assert len(tree.body) == 2
assert isinstance(tree.body[0], ast.Expr) and isinstance(tree.body[0].value, ast.Constant)
guard = tree.body[1]
assert isinstance(guard, ast.If)
assert ast.unparse(guard.test) == "__name__ == '__main__'"
assert not guard.orelse and len(guard.body) == 1
raise_stmt = guard.body[0]
assert isinstance(raise_stmt, ast.Raise)
call = raise_stmt.exc
assert isinstance(call, ast.Call) and isinstance(call.func, ast.Name)
assert call.func.id == "SystemExit"
assert len(call.args) == 1 and isinstance(call.args[0], ast.Constant)
assert not call.keywords and raise_stmt.cause is None
dockerfile = (root / "apps/worker/Dockerfile").read_text()
assert 'urllib.request.urlopen' in dockerfile
assert 'CMD curl' not in dockerfile
print("Retired deploy and stdlib health probe contracts verified (offline).")
