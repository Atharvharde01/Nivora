/**
 * NIVORA Support Page — Interactive Searchable Help Center & Guides
 */

import React, { useState } from "react";
import Hero from "./Hero";
import CreateTicket from "./CreateTicket";

function SupportPage(): JSX.Element {
  const [searchQuery, setSearchQuery] = useState<string>("");

  return (
    <>
      <Hero searchQuery={searchQuery} onSearchChange={setSearchQuery} />
      <CreateTicket
        searchQuery={searchQuery}
        onResetSearch={() => setSearchQuery("")}
      />
    </>
  );
}

export default SupportPage;
