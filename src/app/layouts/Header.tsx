import { LogOut, Menu } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { signOut } from "@/features/auth/services/auth.service";

import { SidebarContent } from "./Sidebar";
import { ThemeToggle } from "./ThemeToggle";

interface Props {
  title: string;
}

export function Header({
  title,
}: Props) {
  const { user } = useAuth();

  async function handleLogout() {
    await signOut();
    window.location.href = "/login";
  }

  return (
    <header className="flex items-center justify-between border-b border-border bg-card px-4 py-4 lg:px-8 lg:py-6">
      <div className="flex min-w-0 items-center gap-3">
        <Sheet>
          <SheetTrigger
            render={
              <Button
                variant="outline"
                size="icon"
                className="lg:hidden"
                aria-label="Abrir menú"
              />
            }
          >
            <Menu />
          </SheetTrigger>

          <SheetContent
            side="left"
            className="flex flex-col gap-0 overflow-y-auto bg-sidebar p-5"
          >
            <SheetTitle className="sr-only">Menú</SheetTitle>
            <SheetDescription className="sr-only">
              Secciones de la aplicación
            </SheetDescription>
            <SidebarContent />
          </SheetContent>
        </Sheet>

        <h1 className="truncate font-heading text-xl font-semibold tracking-tight text-foreground lg:text-2xl">
          {title}
        </h1>
      </div>

      <div className="flex items-center gap-3">
        {user?.email && (
          <span className="hidden text-sm text-muted-foreground md:inline">
            {user.email}
          </span>
        )}

        <ThemeToggle />

        <Button
          variant="outline"
          size="sm"
          onClick={handleLogout}
        >
          <LogOut />
          Salir
        </Button>
      </div>
    </header>
  );
}
