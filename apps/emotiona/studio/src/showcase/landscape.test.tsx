import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { Landscape } from "./landscape";

test("uses the payout curves by default even in the animated frame", () => {
  const { container } = render(<Landscape animated />);

  expect(container.querySelector(".ridge-meteor")).not.toBeInTheDocument();
  expect(
    container.querySelector('[data-landscape="payout"] > svg path[d*="C"]'),
  ).toBeInTheDocument();
});
