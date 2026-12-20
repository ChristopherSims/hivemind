"""Install a capability module on a World app exactly like the integration layer does.

Mirrors tests/test_relations.py::_install so every new capability test exercises the same
principal/command/envelope wiring that create_app uses in production.
"""
from fastapi import Request

from hivemind import models as m
from hivemind.api import envelope


def install_capability(world, module, **options):
    app = world.app
    service = app.state.service

    async def principal(request: Request):
        return app.state.authenticate_request(request)

    def command(p, operation, key, request, function):
        payload = (request.model_dump(by_alias=True, exclude_none=True)
                   if isinstance(request, m.Model) else request)
        return envelope(service.mutate(p, operation, key, payload, function))

    return module.install(app, service, principal, command, envelope, **options)


def admin_principal_id(world):
    row = world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY id LIMIT 1").fetchone()
    assert row is not None, "world has no admin principal"
    return row["id"]


def row_count(world, kind, project_id=None):
    if project_id is None:
        row = world.app.state.store.db.execute(
            "SELECT count(*) FROM resources WHERE kind=? AND deleted=0", (kind,)).fetchone()
    else:
        row = world.app.state.store.db.execute(
            "SELECT count(*) FROM resources WHERE kind=? AND project=? AND deleted=0",
            (kind, project_id)).fetchone()
    return row[0]
