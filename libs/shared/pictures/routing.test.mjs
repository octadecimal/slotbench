import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  otherProjectsJob,
  productJobs,
  scenariaCompanionJobs,
  scenariaReleasePaths,
} from "../../../scripts/ci/route-table.mjs";

describe("CI routing for libs/shared/pictures", () => {
  test("scenariaReleasePaths does not include libs/shared/pictures", () => {
    const matches = scenariaReleasePaths.some(
      (prefix) =>
        "libs/shared/pictures/".startsWith(prefix) ||
        prefix.startsWith("libs/shared/pictures/"),
    );
    assert.equal(matches, false);
  });

  test("shared tag routes to other_projects rather than scenaria", () => {
    assert.equal(productJobs["product:shared"], undefined);
    assert.equal(otherProjectsJob, "other_projects");
    assert.equal(scenariaCompanionJobs.includes("other_projects"), false);
  });
});
