import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Report, instant } from '../core/models';
import { ReportLink, WebsiteStore } from '../core/store';

/**
 * The customer's reports. Loading, failed and empty are told apart (audit I9), and a secure PDF link is shown
 * only inside the card of the report and version it was made for, naming the test and patient (audit I3).
 */
@Component({
  selector: 'forum-reports-list',
  imports: [RouterLink],
  template: `@if (!store.signedIn()) {
      <div class="empty-state">
        <h2>Sign in to access your reports.</h2>
        <a class="button" routerLink="/sign-in" [queryParams]="{ next: '/reports' }">Sign in →</a>
      </div>
    } @else {
      <button class="text-link" [disabled]="store.busy()" (click)="store.loadReports()">
        Refresh reports ↻
      </button>
      @if (store.reports().length > 0) {
        @for (report of store.reports(); track report.id) {
          <article class="panel booking-card">
            <div>
              <span class="status">{{ report.status }}</span>
              <h2>{{ report.test_name }}</h2>
              <p>{{ report.patient_first_name }} · Version {{ report.version }}</p>
              <p>{{ instant(report.released_at) }}</p>
            </div>
            @if (report.status === 'ready' || report.status === 'revised') {
              <div class="report-actions">
                <button
                  class="button outline"
                  [disabled]="store.busy()"
                  (click)="store.openReport(report)"
                >
                  Open secure report ↗
                </button>
                @if (linkFor(report); as link) {
                  <div class="notice-box">
                    <p>Secure link ready: {{ link.testName }} for {{ link.patientFirstName }}.</p>
                    <a
                      class="button outline"
                      [href]="link.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      (click)="store.viewDocument($event, report)"
                      >View PDF ↗</a
                    >
                  </div>
                }
              </div>
            } @else {
              <p>Report is not released yet.</p>
            }
          </article>
        }
      } @else if (store.reportsState() === 'loaded') {
        <div class="empty-state">
          <h2>
            {{
              store.preview() ? 'No patient reports in preview mode.' : 'No reports to show yet.'
            }}
          </h2>
          <p>Your released lab reports will appear here.</p>
        </div>
      } @else if (store.reportsState() === 'failed') {
        <div class="empty-state" role="alert">
          <h2>We could not load your reports.</h2>
          <button class="button" [disabled]="store.busy()" (click)="store.loadReports()">
            Try again
          </button>
        </div>
      } @else {
        <div class="empty-state" role="status">
          <h2>Loading your reports…</h2>
        </div>
      }
    }`,
  styles: `
    .booking-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .booking-card p {
      font-size: 12px;
      margin-top: 7px;
    }
    .status {
      display: inline-block;
      background: var(--blush-light);
      color: var(--primary);
      font-size: 10px;
      border-radius: 20px;
      padding: 4px 10px;
      margin-bottom: 14px;
      text-transform: capitalize;
    }
    .report-actions {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 10px;
    }
  `,
})
export class ReportsList {
  protected readonly store = inject(WebsiteStore);
  protected readonly instant = instant;

  /** The current link, only when it was made for this report and this version. */
  protected linkFor(report: Report): ReportLink | null {
    const link = this.store.documentLink();
    return link && link.reportId === report.id && link.version === report.version ? link : null;
  }
}
