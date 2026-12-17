/**
 * NIVORA Public Website — Root Application Shell & Route Configuration
 * Houses all public marketing/information routes and the unified `/signup` OTP entry point.
 */

import React, { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import Navbar from "./Landing_page/Navbar";
import Footer from "./Landing_page/Footer";
import HomePage from "./Landing_page/Home/HomePage";
import Signup from "./Landing_page/signup/Signup";
import AboutPage from "./Landing_page/about/AboutPage";
import ProductsPage from "./Landing_page/products/ProductsPage";
import PricingPage from "./Landing_page/pricing/PricingPage";
import SupportPage from "./Landing_page/support/SupportPage";
import NotFound from "./Landing_page/NotFound";

const ScrollToTop: React.FC = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo(0, 0);
    }
  }, [pathname]);
  return null;
};

export interface AppProps {
  onAuthRedirect?: (url: string) => void;
}

export const App: React.FC<AppProps> = ({ onAuthRedirect }) => {
  return (
    <>
      <ScrollToTop />
      <Navbar />
      <main>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/signup" element={<Signup onRedirect={onAuthRedirect} />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/products" element={<ProductsPage />} />
          <Route path="/product" element={<Navigate to="/products" replace />} />
          <Route path="/pricing" element={<PricingPage />} />
          <Route path="/support" element={<SupportPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      <Footer />
    </>
  );
};

export default App;
