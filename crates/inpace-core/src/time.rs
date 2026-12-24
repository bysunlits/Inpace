use jiff::{
    Timestamp, ToSpan,
    civil::{Date, Time},
    tz::TimeZone,
};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const SECONDS_PER_DAY: i64 = 86_400;

#[derive(Debug, Error)]
pub enum TimeError {
    #[error("invalid timezone '{0}': {1}")]
    InvalidTimezone(String, String),
    #[error("invalid date '{0}': {1}")]
    InvalidDate(String, String),
    #[error("invalid timestamp ms {0}")]
    InvalidTimestamp(i64),
    #[error("day_start_offset_seconds must be in 0..86400, got {0}")]
    InvalidDayStartOffset(i64),
    #[error("seconds_of_day must be in 0..86400, got {0}")]
    InvalidSecondsOfDay(u32),
    #[error("time calculation overflow: {0}")]
    Calculation(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Weekday {
    Mon,
    Tue,
    Wed,
    Thu,
    Fri,
    Sat,
    Sun,
}

impl Weekday {
    pub const ALL: [Self; 7] = [
        Self::Mon,
        Self::Tue,
        Self::Wed,
        Self::Thu,
        Self::Fri,
        Self::Sat,
        Self::Sun,
    ];

    pub fn from_jiff(day: jiff::civil::Weekday) -> Self {
        match day {
            jiff::civil::Weekday::Monday => Self::Mon,
            jiff::civil::Weekday::Tuesday => Self::Tue,
            jiff::civil::Weekday::Wednesday => Self::Wed,
            jiff::civil::Weekday::Thursday => Self::Thu,
            jiff::civil::Weekday::Friday => Self::Fri,
            jiff::civil::Weekday::Saturday => Self::Sat,
            jiff::civil::Weekday::Sunday => Self::Sun,
        }
    }

    pub fn days_from_monday(self) -> i64 {
        match self {
            Self::Mon => 0,
            Self::Tue => 1,
            Self::Wed => 2,
            Self::Thu => 3,
            Self::Fri => 4,
            Self::Sat => 5,
            Self::Sun => 6,
        }
    }
}

pub fn parse_timezone(name: &str) -> Result<TimeZone, TimeError> {
    TimeZone::get(name).map_err(|e| TimeError::InvalidTimezone(name.to_owned(), e.to_string()))
}

pub fn parse_date(value: &str) -> Result<Date, TimeError> {
    value
        .parse::<Date>()
        .map_err(|e| TimeError::InvalidDate(value.to_owned(), e.to_string()))
}

pub fn validate_day_start_offset(offset_secs: i64) -> Result<(), TimeError> {
    if !(0..SECONDS_PER_DAY).contains(&offset_secs) {
        return Err(TimeError::InvalidDayStartOffset(offset_secs));
    }
    Ok(())
}

fn time_from_seconds(seconds_of_day: u32) -> Result<Time, TimeError> {
    if i64::from(seconds_of_day) >= SECONDS_PER_DAY {
        return Err(TimeError::InvalidSecondsOfDay(seconds_of_day));
    }
    let hour = (seconds_of_day / 3600) as i8;
    let minute = ((seconds_of_day % 3600) / 60) as i8;
    let second = (seconds_of_day % 60) as i8;
    Time::new(hour, minute, second, 0).map_err(|e| TimeError::Calculation(e.to_string()))
}

/// Converts a civil date + wall-clock offset seconds in the given timezone to Unix ms.
pub fn wall_clock_ms(date: Date, seconds_of_day: u32, tz: &TimeZone) -> Result<i64, TimeError> {
    let time = time_from_seconds(seconds_of_day)?;
    let dt = date.to_datetime(time);
    let zoned = tz
        .to_ambiguous_zoned(dt)
        .compatible()
        .map_err(|e| TimeError::Calculation(e.to_string()))?;
    Ok(zoned.timestamp().as_millisecond())
}

/// Returns the start Unix ms of the logical day identified by `date`.
pub fn logical_day_start_ms(
    date: Date,
    tz: &TimeZone,
    day_start_offset_secs: i64,
) -> Result<i64, TimeError> {
    validate_day_start_offset(day_start_offset_secs)?;
    wall_clock_ms(date, day_start_offset_secs as u32, tz)
}

/// Returns `[start_ms, end_ms)` for a logical day identified by `date`.
pub fn logical_day_bounds(
    date: Date,
    tz: &TimeZone,
    day_start_offset_secs: i64,
) -> Result<(i64, i64), TimeError> {
    let start = logical_day_start_ms(date, tz, day_start_offset_secs)?;
    let next = date
        .tomorrow()
        .map_err(|e| TimeError::Calculation(e.to_string()))?;
    let end = logical_day_start_ms(next, tz, day_start_offset_secs)?;
    Ok((start, end))
}

/// Determines the civil calendar date (`YYYY-MM-DD`) of `ts_ms` in `tz` without applying `day_start_offset_secs`.
pub fn civil_date(ts_ms: i64, tz: &TimeZone) -> Result<Date, TimeError> {
    let ts = Timestamp::from_millisecond(ts_ms).map_err(|_| TimeError::InvalidTimestamp(ts_ms))?;
    Ok(ts.to_zoned(tz.clone()).date())
}

/// Determines the logical date that `ts_ms` belongs to, honoring `day_start_offset_secs`
/// and timezone DST transitions cleanly.
pub fn logical_date(
    ts_ms: i64,
    tz: &TimeZone,
    day_start_offset_secs: i64,
) -> Result<Date, TimeError> {
    validate_day_start_offset(day_start_offset_secs)?;
    let civil_date = civil_date(ts_ms, tz)?;
    let boundary = logical_day_start_ms(civil_date, tz, day_start_offset_secs)?;
    if ts_ms < boundary {
        civil_date
            .yesterday()
            .map_err(|e| TimeError::Calculation(e.to_string()))
    } else {
        Ok(civil_date)
    }
}

/// Returns `(iso_week_key, week_start_ms, week_end_ms)` for the Monday-based logical week
/// containing `date`.
pub fn logical_week_bounds(
    date: Date,
    tz: &TimeZone,
    day_start_offset_secs: i64,
) -> Result<(String, i64, i64), TimeError> {
    validate_day_start_offset(day_start_offset_secs)?;
    let wd = Weekday::from_jiff(date.weekday());
    let monday = date
        .checked_sub(wd.days_from_monday().days())
        .map_err(|e| TimeError::Calculation(e.to_string()))?;
    let next_monday = monday
        .checked_add(7.days())
        .map_err(|e| TimeError::Calculation(e.to_string()))?;
    let start_ms = logical_day_start_ms(monday, tz, day_start_offset_secs)?;
    let end_ms = logical_day_start_ms(next_monday, tz, day_start_offset_secs)?;
    let iso = date.iso_week_date();
    let key = format!("{:04}-W{:02}", iso.year(), iso.week());
    Ok((key, start_ms, end_ms))
}

/// Resolves a `TimerType::Daytime { seconds_of_day }` target timestamp inside the current
/// logical day. If `seconds_of_day < day_start_offset_secs`, it refers to the next civil
/// morning before the logical day rolls over (e.g. 01:30 when day starts at 04:00).
pub fn daytime_target_ms(
    logical_day: Date,
    seconds_of_day: u32,
    tz: &TimeZone,
    day_start_offset_secs: i64,
) -> Result<i64, TimeError> {
    validate_day_start_offset(day_start_offset_secs)?;
    if i64::from(seconds_of_day) >= SECONDS_PER_DAY {
        return Err(TimeError::InvalidSecondsOfDay(seconds_of_day));
    }
    let civil_date = if i64::from(seconds_of_day) < day_start_offset_secs {
        logical_day
            .tomorrow()
            .map_err(|e| TimeError::Calculation(e.to_string()))?
    } else {
        logical_day
    };
    wall_clock_ms(civil_date, seconds_of_day, tz)
}

/// Enumerates logical dates strictly after `after_date` up to and including `until_date`.
pub fn dates_between_exclusive_start(after_date: Date, until_date: Date) -> Result<Vec<Date>, TimeError> {
    if until_date <= after_date {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut cur = after_date
        .tomorrow()
        .map_err(|e| TimeError::Calculation(e.to_string()))?;
    while cur <= until_date {
        out.push(cur);
        cur = cur
            .tomorrow()
            .map_err(|e| TimeError::Calculation(e.to_string()))?;
    }
    Ok(out)
}
