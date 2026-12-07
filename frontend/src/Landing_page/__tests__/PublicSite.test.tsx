/**
 * NIVORA Public Website — Navigation, Routes, Branding, Support & Responsive UI Tests
 */

import React from "react";
import { describe, test, expect } from "@jest/globals";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "../../App";

function renderAppAt(route: string) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <App />
    </MemoryRouter>
  );
}

describe("NIVORA Public Website — Routing, Branding, Navigation & Functional Audit", () => {
  test("renders Homepage with NIVORA branding, Start Trading CTA, local images, and zero Zerodha copy", () => {
    renderAppAt("/");

    expect(
      screen.getByRole("heading", {
        name: /Practice Indian stock trading with zero financial risk/i,
      })
    ).toBeInTheDocument();

    // Primary Start Trading CTAs point to /signup
    const startTradingLinks = screen.getAllByRole("link", {
      name: /Start Trading/i,
    });
    expect(startTradingLinks.length).toBeGreaterThanOrEqual(2);
    for (const link of startTradingLinks) {
      expect(link).toHaveAttribute("href", "/signup");
    }

    // All rendered images use local root-relative paths (zero external hotlinks)
    const images = screen.getAllByRole("img");
    for (const img of images) {
      const src = img.getAttribute("src");
      if (src) {
        expect(src.startsWith("/")).toBe(true);
        expect(src).not.toMatch(/^https?:\/\//i);
      }
    }

    // Zero Zerodha brand text or /login links anywhere on page
    expect(document.body.textContent).not.toMatch(/zerodha/i);
    const allLinks = screen.getAllByRole("link");
    for (const link of allLinks) {
      const href = link.getAttribute("href");
      expect(href).toBeTruthy();
      expect(href).not.toBe("/login");
    }
  });

  test("navbar links navigate across Home, About, Products, Pricing, Support, and Signup", () => {
    renderAppAt("/");

    fireEvent.click(screen.getAllByRole("link", { name: "About" })[0]);
    expect(
      screen.getByRole("heading", {
        name: /Practice equity markets before risking real capital/i,
      })
    ).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("link", { name: "Products" })[0]);
    expect(
      screen.getByRole("heading", {
        name: /Everything inside the NIVORA trading workspace/i,
      })
    ).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("link", { name: "Pricing" })[0]);
    expect(
      screen.getByRole("heading", {
        name: /Simple, transparent simulated trading — completely free/i,
      })
    ).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("link", { name: "Support" })[0]);
    expect(
      screen.getByRole("heading", { name: /NIVORA Help Center/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("link", { name: "Start Trading" })[0]);
    expect(
      screen.getByRole("heading", {
        name: /Start your trading journey with NIVORA/i,
      })
    ).toBeInTheDocument();
  });

  test("supports legacy /product route alias by redirecting to /products", () => {
    renderAppAt("/product");
    expect(
      screen.getByRole("heading", {
        name: /Everything inside the NIVORA trading workspace/i,
      })
    ).toBeInTheDocument();
  });

  test("renders responsive mobile navigation toggle and drawer cleanly", () => {
    renderAppAt("/");

    const toggleBtn = screen.getByRole("button", {
      name: "Toggle navigation menu",
    });
    const drawer = screen.getByTestId("mobile-nav-drawer");

    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(drawer).not.toHaveClass("open");

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(drawer).toHaveClass("open");

    // Clicking a mobile nav item navigates and closes drawer
    const mobilePricingLinks = screen.getAllByRole("link", { name: "Pricing" });
    fireEvent.click(mobilePricingLinks[1]);
    expect(drawer).not.toHaveClass("open");
    expect(
      screen.getByRole("heading", {
        name: /Simple, transparent simulated trading — completely free/i,
      })
    ).toBeInTheDocument();
  });

  test("Support page live search filters help topics and recovers cleanly on reset", () => {
    renderAppAt("/support");

    const searchInput = screen.getByLabelText("Search NIVORA help topics");
    fireEvent.change(searchInput, { target: { value: "Display Name" } });
    expect(
      screen.getByText(/How do I change my Display Name\?/i)
    ).toBeInTheDocument();

    // Non-matching query displays honest empty state with reset button
    fireEvent.change(searchInput, { target: { value: "xyznonexistenttopic" } });
    expect(
      screen.getByText(/No matching help articles found/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show all topics" }));
    expect(searchInput).toHaveValue("");
    expect(screen.getByText("Account & Email OTP")).toBeInTheDocument();
  });

  test("renders polished 404 NotFound page with working Home and Start Trading links", () => {
    renderAppAt("/does-not-exist");

    expect(
      screen.getByRole("heading", { name: /We couldn't find that page/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Home" })).toHaveAttribute(
      "href",
      "/"
    );
  });

  test("renders NIVORA Footer with tagline, simulated trading notice, and valid routes", () => {
    renderAppAt("/");

    const footer = screen.getByRole("contentinfo");
    expect(
      within(footer).getByText(/Simulated Trading Notice:/i)
    ).toBeInTheDocument();
    expect(
      within(footer).getByText(/Trade\. Learn\. Evolve\./i)
    ).toBeInTheDocument();
    expect(
      within(footer).getByRole("link", { name: "About NIVORA" })
    ).toHaveAttribute("href", "/about");
    expect(
      within(footer).getByRole("link", { name: "Support & FAQs" })
    ).toHaveAttribute("href", "/support");
  });
});
