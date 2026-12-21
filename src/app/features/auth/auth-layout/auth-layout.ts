import { Component, Injectable, ViewEncapsulation, inject, signal } from '@angular/core';
import {
  CanDeactivateFn,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  Router,
  RouterLink,
  RouterOutlet,
} from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

const path = (url: string) => url.split(/[?#]/)[0];

@Injectable({ providedIn: 'root' })
export class AuthSwap {
  readonly covering = signal(false);
}

// Teal covers the card before moving between login and register
export const coverGuard: CanDeactivateFn<unknown> = (_c, _r, _s, next) => {
  const swap = inject(AuthSwap);
  const skip = matchMedia('(max-width: 900px), (prefers-reduced-motion: reduce)').matches;
  if (skip || !['/login', '/register'].includes(path(next.url))) return true;
  swap.covering.set(true);
  return new Promise<boolean>((done) => setTimeout(() => done(true), 800));
};

@Component({
  selector: 'app-auth-layout',
  standalone: true,
  imports: [RouterOutlet, RouterLink],
  templateUrl: './auth-layout.html',
  styleUrl: './auth-layout.css',
  encapsulation: ViewEncapsulation.None, // so these styles reach the login and register forms
})
export class AuthLayoutComponent {
  private swap = inject(AuthSwap);
  readonly covering = this.swap.covering;
  readonly signup = signal(location.pathname.endsWith('/register'));

  constructor() {
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((e) => {
        if (e instanceof NavigationEnd) this.signup.set(path(e.urlAfterRedirects) === '/register');
        if (
          e instanceof NavigationEnd ||
          e instanceof NavigationCancel ||
          e instanceof NavigationError
        ) {
          // short wait so the new form is drawn hidden first, then fades in
          setTimeout(() => this.covering.set(false), 50);
        }
      });
  }
}
