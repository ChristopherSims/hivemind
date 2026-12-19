"""Static checks for release container tagging and image packaging workflows."""

from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
WORKFLOWS = REPO / ".github" / "workflows"


def test_container_workflow_tags_every_package_with_version():
    workflow = (WORKFLOWS / "container.yml").read_text(encoding="utf-8")
    assert "tr -d '[:space:]' < VERSION" in workflow
    assert "id: version" in workflow
    assert "type=raw,value=${{ steps.version.outputs.version }},priority=1000" in workflow
    assert "type=sha,prefix=sha-,format=short" in workflow
    assert "org.opencontainers.image.version=${{ steps.version.outputs.version }}" in workflow
    assert 'test "v$VERSION" = "${GITHUB_REF_NAME}"' in workflow


def test_release_image_workflow_requires_version_match_for_tag_packages():
    workflow = (WORKFLOWS / "release-image.yml").read_text(encoding="utf-8")
    assert 'test "v$(tr -d \'[:space:]\' < VERSION)" = "${GITHUB_REF_NAME}"' in workflow
    assert 'tag_name: v${{ steps.v.outputs.version }}' in workflow
