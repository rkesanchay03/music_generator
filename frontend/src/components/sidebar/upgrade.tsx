"use client";

import { authClient } from "~/lib/auth-client";
import { Button } from "../ui/button";

export default function Upgrade() {
  const upgrade = async () => {
    await authClient.checkout({
      products: [
        "9c7dd926-2792-4303-bda7-85c60a2078ff",
        "8246398a-3942-466d-b8bd-a59fa5159bcf",
        "9a6cd1d7-930c-46d1-b5c3-657dbedd5616",
      ],
    });
  };
  return (
    <Button
      variant="outline"
      size="sm"
      className="ml-2 cursor-pointer text-orange-400"
      onClick={upgrade}
    >
      Upgrade
    </Button>
  );
}
