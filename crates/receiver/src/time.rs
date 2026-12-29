//! GPS time and the calendar.

const WEEK: f64 = 604_800.0;
/// Unix time of the GPS epoch, 6 January 1980.
const EPOCH: f64 = 315_964_800.0;
/// Unix times at which a leap second was added since then. GPS time ignores
/// them, so it has slipped ahead of UTC by one second for each.
const LEAPS: [f64; 18] = [
    362_793_600.0,
    394_329_600.0,
    425_865_600.0,
    489_024_000.0,
    567_993_600.0,
    631_152_000.0,
    662_688_000.0,
    709_948_800.0,
    741_484_800.0,
    773_020_800.0,
    820_454_400.0,
    867_715_200.0,
    915_148_800.0,
    1_136_073_600.0,
    1_230_768_000.0,
    1_341_100_800.0,
    1_435_708_800.0,
    1_483_228_800.0,
];

/// Turns a week number as sent (ten bits) and a time of week into Unix time.
///
/// The week number wraps every 1,024 weeks, so the message alone cannot say
/// which of several dates it means. This picks the latest one that is not
/// after `now`.
pub fn unix(week: u32, seconds_of_week: f64, now: f64) -> f64 {
    let current = ((now - EPOCH) / WEEK).floor() as u32;
    let wraps = current.saturating_sub(week) / 1024;
    let gps = EPOCH + (week + 1024 * wraps) as f64 * WEEK + seconds_of_week;
    let leaps = LEAPS.iter().enumerate().filter(|&(i, &at)| gps - i as f64 > at).count();
    gps - leaps as f64
}

/// The week, counted from 1980 without wrapping, and the seconds into it.
pub fn gps(unix: f64) -> (u32, f64) {
    let leaps = LEAPS.iter().filter(|&&at| unix >= at).count();
    let since = unix - EPOCH + leaps as f64;
    ((since / WEEK).floor() as u32, since.rem_euclid(WEEK))
}

/// Unix time as a date and time, such as `2013-04-04 06:23:31`.
pub fn calendar(unix: f64) -> String {
    let seconds = unix.floor() as i64;
    let (day, time) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Counting years from March puts the leap day at the end of one, and 400
    // years always have the same number of days.
    let from_march = day + 719_468;
    let (era, day) = (from_march.div_euclid(146_097), from_march.rem_euclid(146_097));
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let day = day - (153 * month + 2) / 5 + 1;
    let (month, next) = if month < 10 { (month + 3, 0) } else { (month - 9, 1) };
    let year = year + era * 400 + next;
    format!("{year}-{month:02}-{day:02} {:02}:{:02}:{:02}", time / 3600, time / 60 % 60, time % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wrapped_week_number_becomes_the_latest_possible_date() {
        // Week 710 was 4 April 2013 on a Thursday, 16 leap seconds in.
        let now = 1_798_560_000.0;
        let thursday = 4.0 * 86_400.0 + 6.0 * 3600.0 + 23.0 * 60.0 + 31.0 + 16.0;
        assert_eq!(unix(710, thursday, now), 1_365_056_611.0);
    }

    #[test]
    fn gps_time_undoes_unix_time() {
        for at in [1_365_056_611.0, 1_498_115_400.0, 1_798_560_000.0] {
            let (week, seconds) = gps(at);
            assert_eq!(unix(week % 1024, seconds, 1_798_560_000.0), at);
        }
    }

    #[test]
    fn dates_are_right_around_leap_days() {
        assert_eq!(calendar(0.0), "1970-01-01 00:00:00");
        assert_eq!(calendar(951_782_400.0), "2000-02-29 00:00:00");
        assert_eq!(calendar(1_365_056_611.0), "2013-04-04 06:23:31");
        assert_eq!(calendar(1_709_251_199.0), "2024-02-29 23:59:59");
        assert_eq!(calendar(1_709_251_200.0), "2024-03-01 00:00:00");
    }
}
