import type { MetadataRoute } from "next";

import { siteConfig } from "@/config/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/api/",
        "/design-system",
        // Private portal paths (no such routes are live yet; protective for later components).
        "/patient",
        "/patient/",
        "/psychologist",
        "/psychologist/",
        "/super-admin",
        "/super-admin/",
      ],
    },
    sitemap: `${siteConfig.url}/sitemap.xml`,
    host: siteConfig.url,
  };
}
